import { children, preflight } from './xmlPreflight';
import type { CutItem, CutKind, CutMedia, CutTimeline, CutTrack } from './model';
import { premiereSourceOffset, ticksForFrames } from './premiereTime';
import { cutFrameOffset, fitsDissolve, isAlignment } from './dissolves';
import { readXmlLevel } from './xmemlLevels';
import { formatTimecode, parseTimecode, xmemlRate } from './xmemlTime';
import { restoreXmlGain } from './xmlGain';

const maxSeconds = 7 * 24 * 3600;
const epsilon = 1e-9;

interface PhysicalCut {
  item: CutItem;
  links: Map<string, number | undefined>;
  resolved: Map<PhysicalCut, number | undefined>;
  neighbors: Set<PhysicalCut>;
  channel?: number;
  track: CutTrack;
  context: string;
}

/** FCP7 XML only. Index the document once, then parse just the chosen edit.
 * File URLs are inert labels. Only a later explicit review can bind media. */
export function openXmeml(text: string, language: 'en' | 'de' = 'en') {
  const tr = (en: string, de: string) => language === 'de' ? de : en;
  let context = '';
  function fail(en: string, de: string): never {
    throw new Error(context + tr(en, de));
  }
  function invalid(): never {
    return fail('Invalid or unsupported FCP 7 XML (xmeml v4/v5).', 'Ungültiges oder nicht unterstütztes FCP-7-XML (xmeml v4/v5).');
  }
  function limit(): never {
    return fail('This XML exceeds the import limits.', 'Diese XML-Datei überschreitet die Importgrenzen.');
  }
  function one(parent: Element | undefined, tag: string): Element | undefined {
    const matches = children(parent, tag);
    if (matches.length > 1) invalid();
    return matches[0];
  }
  function bounded(s: string, max = 512) {
    if (s.length > max) limit();
    return s;
  }
  function value(parent: Element | undefined, tag: string, max = 512) {
    const node = one(parent, tag);
    if (node?.firstElementChild) invalid();
    return bounded(node?.textContent?.trim() ?? '', max);
  }
  function integer(s: string) {
    if (!/^-?\d+(?:\.0+)?$/.test(s) || !Number.isSafeInteger(Number(s))) invalid();
    return Number(s);
  }
  function positive(parent: Element | undefined, tag: string) {
    if (!one(parent, tag)) return;
    const n = integer(value(parent, tag));
    if (n <= 0) invalid();
    return n;
  }
  function flag(parent: Element, tag: string, fallback: boolean) {
    if (!one(parent, tag)) return fallback;
    const raw = value(parent, tag).toUpperCase();
    if (raw === 'TRUE' || raw === '1') return true;
    if (raw === 'FALSE' || raw === '0') return false;
    return invalid();
  }
  function rate(parent: Element, inherited?: number): number {
    const nodes = children(parent, 'rate');
    if (!nodes.length) return inherited ?? invalid();
    // OTIO's FCP adapter can emit the same rate twice on one clipitem.
    const rates = nodes.map(node => {
      const base = integer(value(node, 'timebase'));
      const ntsc = flag(node, 'ntsc', false);
      if (ntsc && ![24, 30, 60].includes(base)) invalid();
      try { return xmemlRate(ntsc ? base * 1000 / 1001 : base).fps; }
      catch { return invalid(); }
    });
    if (rates.some(r => r !== rates[0])) invalid();
    return rates[0];
  }
  function seconds(frames: number, fps: number) {
    if (frames < 0 || frames / fps > maxSeconds) invalid();
    return frames / fps;
  }
  function clock(parent: Element, fps: number) {
    const node = one(parent, 'timecode');
    if (!node) return;
    const display = value(node, 'displayformat');
    const label = value(node, 'string');
    const drop = display ? display === 'DF' : label.includes(';');
    if ((display && !['DF', 'NDF'].includes(display)) || rate(node, fps) !== fps ||
      (drop && fps !== 30000 / 1001 && fps !== 60000 / 1001) || integer(value(node, 'field') || '0') !== 0) invalid();
    let frame = one(node, 'frame') ? integer(value(node, 'frame')) : undefined;
    if (label) {
      let parsed: number;
      try { parsed = parseTimecode(label, fps, drop); }
      catch { return invalid(); }
      if (frame !== undefined && frame !== parsed) invalid();
      frame = parsed;
    }
    if (frame === undefined) invalid();
    try { formatTimecode(frame, fps, drop); } // Reject a wrapping origin, including frame-only inputs.
    catch { return invalid(); }
    return {start: seconds(frame, fps), drop, reel: value(one(node, 'reel'), 'name')};
  }

  const xml = text.replace(/^\uFEFF/, '');
  preflight(xml, 'xmeml', invalid, limit);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root.tagName !== 'xmeml' || !['4', '5'].includes(root.getAttribute('version') ?? '') ||
    doc.querySelector('parsererror')) invalid();
  const sequences: Element[] = [];
  function discover(parent: Element) {
    for (const el of children(parent)) {
      if (el.tagName === 'sequence') sequences.push(el);
      else if (['project', 'children', 'bin'].includes(el.tagName)) discover(el);
    }
  }
  discover(root);
  if (sequences.length > 128) limit();
  if (!sequences.length) fail('No FCP 7 sequences found.', 'Keine FCP-7-Sequenzen gefunden.');
  const names = sequences.map((s, i) => value(s, 'name') || tr('Sequence ', 'Sequenz ') + (i + 1));
  // Bind references only to a unique full definition. May appear in an
  // earlier/later edit, a master clip or a different project bin.
  function indexDefinitions(tag: 'file' | 'clipitem') {
    const definitions = new Map<string, Element | undefined>();
    for (const el of doc.querySelectorAll(tag)) {
      const id = bounded(el.getAttribute('id') ?? '');
      if (id && el.firstElementChild) definitions.set(id, definitions.has(id) ? undefined : el);
    }
    return definitions;
  }
  const files = indexDefinitions('file');
  const definitions = indexDefinitions('clipitem');

  function read(index: number): CutTimeline {
    context = '';
    if (!Number.isInteger(index) || !sequences[index]) invalid();
    const seq = sequences[index];
    context = names[index] + ' · ';
    const warnings = new Set<string>();
    function warn(en: string, de: string) {
      if (warnings.size < 63) warnings.add(context + tr(en, de));
      else warnings.add(tr('Additional warnings omitted.', 'Weitere Hinweise ausgeblendet.'));
    }
    function checkEffects(parent: Element, audioClip = false) {
      const levels: Element[] = [];
      for (const filter of children(parent, 'filter')) {
        const effect = one(filter, 'effect');
        const labels = ['effectid', 'name', 'effecttype', 'effectcategory'].map(tag => value(effect, tag)).join(' ');
        if (!effect || /speed|time.?remap|time.?warp|retime|freeze|reverse|velocity/i.test(labels)) {
          fail('Speed changes are unsupported.', 'Geschwindigkeitsänderungen werden nicht unterstützt.');
        }
        if (value(effect, 'effectid') === 'audiolevels') {
          if (audioClip) levels.push(filter);
          else warn('Audio Levels outside an audio clip are omitted.', 'Audiopegel außerhalb eines Audioclips entfallen.');
        } else warn('Other filters are omitted.', 'Weitere Filter entfallen.');
      }
      if (levels.length === 1) return levels[0];
      if (levels.length > 1) {
        warn('Multiple Audio Levels filters. Clip gain is omitted.', 'Mehrere Audio-Levels-Filter. Der Clip-Pegel entfällt.');
      }
    }
    const fps = rate(seq);
    const origin = clock(seq, fps);
    const media = one(seq, 'media');
    if (!media || one(seq, 'sequence')) invalid();
    checkEffects(seq);
    if (['in', 'out'].some(field => one(seq, field) && integer(value(seq, field)) >= 0)) {
      warn('Imports the entire sequence. In/out selection is omitted.',
        'Die gesamte Sequenz wird importiert. Der markierte In-/Out-Bereich entfällt.');
    }
    const result: CutTimeline = {
      name: names[index], frameRate: fps, globalStart: origin?.start ?? 0, dropFrame: origin?.drop ?? false,
      duration: 0, media: [], tracks: [], markers: [], warnings: [],
    };
    const markers = children(seq, 'marker');
    if (markers.length > 2000) limit();
    for (const marker of markers) {
      const from = integer(value(marker, 'in'));
      const to = integer(value(marker, 'out') || '-1');
      if (to !== -1 && to < from) invalid();
      const start = seconds(from, fps);
      if (to !== -1) seconds(to, fps);
      result.markers.push({name: value(marker, 'name'), start, duration: to === -1 ? 0 : (to - from) / fps});
    }

    const byFile = {Audio: new Map<Element, CutMedia>(), Video: new Map<Element, CutMedia>()};
    function source(el: Element, kind: CutKind, clipRate: number) {
      const reference = one(el, 'file');
      if (!reference) invalid();
      const id = bounded(reference.getAttribute('id') ?? '');
      const file = id ? files.get(id) : reference;
      if (!file) fail('Missing or ambiguous file definition.', 'Dateidefinition fehlt oder ist nicht eindeutig.');
      const existing = byFile[kind].get(file);
      if (existing) return existing;
      if (result.media.length >= 512) limit();
      const sourceRate = rate(file, clipRate);
      const tc = clock(file, sourceRate);
      const name = value(file, 'name') || value(el, 'name') || id;
      const info: CutMedia = {key: 'media-' + result.media.length, kind, name, sourceRate};
      const url = value(file, 'pathurl', 8192);
      if (url) info.url = url;
      else warn('Assign a local file to the missing reference.', 'Fehlender Referenz eine lokale Datei zuweisen.');
      if (tc) {
        info.sourceStart = tc.start;
        info.sourceDropFrame = tc.drop;
        if (tc.reel) info.reel = tc.reel;
      }
      if (one(file, 'duration')) info.duration = seconds(integer(value(file, 'duration')), sourceRate);
      const stream = one(file, 'media');
      if (kind === 'Audio') {
        const audio = children(stream, 'audio');
        const count = audio.reduce((sum, a) => sum + (positive(a, 'channelcount') ?? 0), 0);
        if (count > 2 || audio.length > 2) unsupportedChannels();
        if (count) info.channels = count;
        info.sampleRate = positive(one(audio[0], 'samplecharacteristics'), 'samplerate');
      } else {
        const video = one(stream, 'video');
        if (video && flag(video, 'stillframe', false)) invalid();
        const specs = one(video, 'samplecharacteristics');
        info.width = positive(specs, 'width') ?? positive(file, 'width');
        info.height = positive(specs, 'height') ?? positive(file, 'height');
      }
      byFile[kind].set(file, info);
      result.media.push(info);
      return info;
    }

    function unsupportedChannels(): never {
      return fail('Only whole sources and matching linked stereo pairs are supported.',
        'Nur vollständige Quellen und übereinstimmende verknüpfte Stereopaare werden unterstützt.');
    }
    function unsupportedTransition(): never {
      return fail('Only two-clip transitions with full handles are supported (Cross Dissolve or linear Cross Fade 0 dB).',
        'Nur Übergänge zwischen zwei Clips mit vollständigem Überhang werden unterstützt (Bildüberblendung oder lineare Audioüberblendung mit 0 dB).');
    }
    // The effect ID is authoritative. Never substitute a linear envelope for
    // constant power or for a customized/keyframed fade.
    function transition(el: Element, kind: CutKind) {
      const effect = one(el, 'effect');
      if (!effect || el.previousElementSibling?.tagName !== 'clipitem' ||
          el.nextElementSibling?.tagName !== 'clipitem' || rate(el, fps) !== fps ||
          children(el).some(c => !['rate', 'start', 'end', 'alignment', 'name', 'effect', 'cutPointTicks'].includes(c.tagName)) ||
          children(effect).some(c => !['name', 'effectid', 'effectcategory', 'effecttype', 'mediatype',
            'wipecode', 'wipeaccuracy', 'startratio', 'endratio', 'reverse'].includes(c.tagName))) unsupportedTransition();
      const id = value(effect, 'effectid') || value(effect, 'name');
      const known = kind === 'Video' ? id === 'Cross Dissolve' : /^(Cross Fade \(0 ?dB\)|Constant Gain)$/.test(id);
      if (!known || (one(effect, 'mediatype') && value(effect, 'mediatype') !== kind.toLowerCase()) ||
          (one(effect, 'effecttype') && value(effect, 'effecttype') !== 'transition') ||
          flag(effect, 'reverse', false) || integer(value(effect, 'wipecode') || '0') !== 0 ||
          integer(value(effect, 'startratio') || '0') !== 0 || integer(value(effect, 'endratio') || '1') !== 1) {
        unsupportedTransition();
      }
      const start = integer(value(el, 'start')), end = integer(value(el, 'end'));
      const alignment = value(el, 'alignment');
      if (start < 0 || end <= start || end / fps > maxSeconds || !isAlignment(alignment)) unsupportedTransition();
      if (one(el, 'cutPointTicks')) {
        const offset = cutFrameOffset(end - start, alignment);
        if (value(el, 'cutPointTicks') !== ticksForFrames(offset, fps)?.toString()) unsupportedTransition();
      }
      return {start, end, alignment};
    }
    const predecessors = new Map<CutItem, CutItem>();
    const ignoredTicks: string[] = [];
    let refinedAudio = false;
    const cuts: PhysicalCut[] = [];
    const ids = new Map<string, PhysicalCut>();
    for (const kind of ['Video', 'Audio'] as const) {
      context = names[index] + ' · ' + kind + ' · ';
      const container = one(media, kind.toLowerCase());
      if (!container) continue;
      checkEffects(container);
      const specs = one(one(container, 'format'), 'samplecharacteristics');
      if (kind === 'Audio') result.sampleRate = positive(specs, 'samplerate');
      else {
        result.width = positive(specs, 'width');
        result.height = positive(specs, 'height');
      }
      for (const [i, lane] of children(container, 'track').entries()) {
        if (result.tracks.length >= 128) limit();
        const label = kind[0] + (i + 1);
        const prefix = names[index] + ' · ' + label + ' · ';
        context = prefix;
        const name = value(lane, 'name') || bounded(lane.getAttribute('MZ.TrackName') ?? '') || label;
        const track: CutTrack = {kind, name, enabled: flag(lane, 'enabled', true), clips: []};
        result.tracks.push(track);
        const split = integer(lane.getAttribute('totalExplodedTrackCount') ?? '1');
        const side = integer(lane.getAttribute('currentExplodedTrackIndex') ?? '0');
        if (split < 1 || split > 2 || side < 0 || side >= split) unsupportedChannels();
        if (flag(lane, 'locked', false)) warn('Track lock is omitted.', 'Spursperre entfällt.');
        checkEffects(lane);
        const transitions = new Map<Element, ReturnType<typeof transition>>();
        for (const node of children(lane, 'transitionitem')) transitions.set(node, transition(node, kind));
        let position = 0;
        for (const child of children(lane)) {
          if (child.tagName === 'transitionitem') continue;
          if (['name', 'enabled', 'locked', 'outputchannelindex', 'filter'].includes(child.tagName)) continue;
          context = prefix + tr('item ', 'Element ') + (++position) + ' · ';
          const id = bounded(child.getAttribute('id') ?? '');
          if (id && ids.has('#' + id)) invalid();
          const el = child.tagName === 'clipitem' && !child.firstElementChild ? definitions.get(id) : child;
          if (!el) invalid();
          if (cuts.length >= 10000) limit();
          if (el.tagName !== 'clipitem' || !flag(el, 'enabled', true) || flag(el, 'stillframe', false) ||
            one(el, 'sequence') || one(el, 'multiclip') || one(el, 'effect')) {
            fail('Only enabled clips are supported. Remove generators and nested edits.',
              'Nur aktive Clips werden unterstützt. Generatoren und verschachtelte Schnitte entfernen.');
          }
          const level = checkEffects(el, kind === 'Audio');
          if (children(el, 'marker').length) warn('Source markers are omitted.', 'Quellmarker entfallen.');
          if (one(el, 'timecode')) warn('Separate clip timecode is omitted. Source timing uses the file clock.',
            'Separater Clip-Timecode entfällt. Für die Quelle gilt der Datei-Timecode.');
          for (const field of ['mixedratesoffset', 'subframeoffset', 'mediadelay', 'stillframeoffset']) {
            if (one(el, field) && !/^[+-]?0+(?:\.0+)?$/.test(value(el, field))) {
              if (field === 'subframeoffset') fail(
                'Unsupported subframeoffset. Its units cannot be determined from this XML.',
                'Nicht unterstütztes subframeoffset. Die Einheit ist aus dieser XML-Datei nicht ermittelbar.');
              fail('Unsupported timing offset.', 'Nicht unterstützter Zeitversatz.');
            }
          }
          const clipRate = rate(el, fps);
          // Source in/out already include the handles. A -1 record boundary
          // takes its actual value from the adjacent transition, never the cut.
          const head = child.previousElementSibling && transitions.get(child.previousElementSibling);
          const tail = child.nextElementSibling && transitions.get(child.nextElementSibling);
          const rawStart = integer(value(el, 'start')), rawEnd = integer(value(el, 'end'));
          if ((rawStart === -1) !== !!head || (rawEnd === -1) !== !!tail ||
              ((head || tail) && clipRate !== fps)) unsupportedTransition();
          const start = head?.start ?? rawStart, end = tail?.end ?? rawEnd;
          const from = integer(value(el, 'in')), to = integer(value(el, 'out'));
          const duration = (end - start) / fps;
          if (end <= start || to <= from || Math.abs(duration - (to - from) / clipRate) > epsilon) {
            fail('Source and sequence cut durations must match.', 'Schnittdauer in Quelle und Sequenz muss übereinstimmen.');
          }
          const file = source(el, kind, clipRate);
          if ((head || tail) && file.sourceRate !== fps) unsupportedTransition();
          let sourceOffset = seconds(from, clipRate);
          let exactSourceClock = file.sourceRate === clipRate;
          if (one(el, 'pproTicksIn') || one(el, 'pproTicksOut')) {
            const precise = premiereSourceOffset(value(el, 'pproTicksIn'), value(el, 'pproTicksOut'),
              from, to, clipRate, kind === 'Audio');
            exactSourceClock &&= precise === sourceOffset;
            if (precise === undefined) {
              if (ignoredTicks.length < 64) ignoredTicks.push(context);
            } else if (precise !== sourceOffset) {
              sourceOffset = precise;
              refinedAudio = true;
            }
          }
          if (Math.max(seconds(to, clipRate), sourceOffset + duration) > (file.duration ?? maxSeconds) + epsilon) {
            fail('Cut lies outside the source media.', 'Schnitt liegt außerhalb des Quellmediums.');
          }
          result.duration = Math.max(result.duration, seconds(end, fps));
          const item: CutItem = {
            name: value(el, 'name') || file.name, startTime: seconds(start, fps),
            sourceOffset, mediaKey: file.key, duration,
          };
          // Keys with a transition, a separate slip or a conflicting file
          // rate do not have one unambiguous source-frame clock.
          const gain = level && readXmlLevel(level, warn,
            head || tail || !exactSourceClock
              ? undefined : {from, to, rate: clipRate, start: item.startTime});
          if (Array.isArray(gain)) item.xmlGain = gain;
          else if (gain !== undefined && gain !== 1) {
            item.audio = {gain, fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear'};
          }
          if (head) {
            const previous = track.clips.at(-1);
            item.dissolve = {duration: (head.end - head.start) / fps, alignment: head.alignment};
            if (!previous || !fitsDissolve(previous, item)) unsupportedTransition();
            predecessors.set(item, previous);
          }
          const links = new Map<string, number | undefined>();
          for (const link of children(el, 'link')) {
            const target = value(link, 'linkclipref');
            const address = target ? '#' + target :
              [value(link, 'mediatype'), positive(link, 'trackindex'), positive(link, 'clipindex')].join(':');
            const group = positive(link, 'groupindex');
            if (links.has(address) && links.get(address) !== group) invalid();
            links.set(address, group);
          }
          const src = one(el, 'sourcetrack');
          const type = value(src, 'mediatype');
          if (type && type !== kind.toLowerCase()) invalid();
          const number = positive(src, 'trackindex');
          if ((number ?? 1) > (kind === 'Video' ? 1 : file.channels ?? 2)) unsupportedChannels();
          if (split === 2) {
            // Premiere can put a mono cut on the first lane of a stereo track.
            if (kind !== 'Audio' || (side === 1 && file.channels === 1) || (number && number !== side + 1)) unsupportedChannels();
            file.channels ??= 2;
          }
          const channel = kind === 'Audio' ? (split === 2 ? side + 1 : number) : undefined;
          const cut: PhysicalCut = {item, links, channel, track, context, resolved: new Map(), neighbors: new Set()};
          if (id) ids.set('#' + id, cut);
          ids.set([kind.toLowerCase(), i + 1, position].join(':'), cut);
          cuts.push(cut);
          track.clips.push(item);
        }
        // Transition adjacency comes from document order. Do not relink
        // handles to a different neighbor by sorting that track.
        if (!transitions.size) track.clips.sort((a, b) => a.startTime - b.startTime);
        for (let j = 1; j < track.clips.length; j++) {
          const prior = track.clips[j - 1];
          if (!track.clips[j].dissolve && prior.startTime + prior.duration > track.clips[j].startTime + epsilon) {
            fail('Overlapping cuts on one track.', 'Überlappende Schnitte auf einer Spur.');
          }
        }
      }
    }

    context = names[index] + ' · ';
    if (media.querySelectorAll('track').length !== result.tracks.length ||
        media.querySelectorAll('clipitem, transitionitem, generatoritem').length !== cuts.length + predecessors.size) invalid();
    if (predecessors.size) warn('Check dissolve timing and linear audio fades against a reference render.',
      'Überblendungszeiten und lineare Audioblenden mit einer Referenzausgabe vergleichen.');
    if (refinedAudio) warn('Premiere ticks refine audio source trims. Timeline positions still use XML frames.',
      'Premiere-Ticks präzisieren den Audio-Quellschnitt. Timeline-Positionen folgen weiterhin dem XML-Bildraster.');
    for (const location of ignoredTicks) {
      context = location;
      warn('Unsupported or inconsistent Premiere tick pair. This clip uses XML frames.',
        'Unvollständige oder nicht unterstützte Premiere-Ticks. Für diesen Clip gilt das XML-Bildraster.');
    }

    // Resolve links in this sequence only. A one-way reference is sufficient
    // for an edit group. Combining physical channels requires stronger proof:
    // reciprocal links, the same file, trims, enabled state and placement.
    for (const cut of cuts) {
      context = cut.context;
      for (const [ref, group] of cut.links) {
        const other = ids.get(ref);
        if (!other) fail('Unresolved clip link.', 'Nicht auflösbare Clip-Verknüpfung.');
        if (cut.resolved.has(other) && cut.resolved.get(other) !== group) invalid();
        cut.resolved.set(other, group);
        if (other === cut) continue;
        cut.neighbors.add(other);
        other.neighbors.add(cut);
      }
    }
    const rightChannels = new Set<CutItem>();
    const paired = new Map<CutItem, CutItem>();
    const secondary = new Set<CutTrack>();
    const details = new Map(result.media.map(m => [m.key, m]));
    for (const cut of cuts) {
      context = cut.context;
      for (const [other, group] of cut.resolved) {
        if (cut === other || !other.resolved.has(cut)) continue;
        // A linked group may contain multiple simultaneous stereo pairs.
        // groupindex distinguishes them even when all the trims are identical.
        const own = cut.resolved.get(cut);
        const otherGroup = other.resolved.get(other), reverse = other.resolved.get(cut);
        if ((own && group && group !== own) || (otherGroup && reverse && otherGroup !== reverse)) continue;
        if (own && own === group && (!cut.channel || !other.channel || cut.channel === other.channel)) unsupportedChannels();
        if (cut.channel !== 2 || other.channel !== 1) continue;
        const a = cut.item, b = other.item;
        if (cut.track === other.track || cut.track.enabled !== other.track.enabled || a.mediaKey !== b.mediaKey ||
          a.startTime !== b.startTime || a.sourceOffset !== b.sourceOffset || a.duration !== b.duration ||
          a.dissolve?.duration !== b.dissolve?.duration || a.dissolve?.alignment !== b.dissolve?.alignment) continue;
        if (paired.has(a) || paired.has(b)) unsupportedChannels();
        // Never spread one channel's trim to both sides of a stereo source.
        if ((a.audio?.gain ?? 1) !== (b.audio?.gain ?? 1) || a.xmlGain?.length !== b.xmlGain?.length ||
            a.xmlGain?.some((p, i) => p.time !== b.xmlGain![i].time || p.value !== b.xmlGain![i].value)) {
          delete a.audio;
          delete b.audio;
          delete a.xmlGain;
          delete b.xmlGain;
          warn('Stereo channel gains differ. Clip gain is omitted on both channels.',
            'Unterschiedliche Stereo-Kanalpegel. Der Clip-Pegel entfällt auf beiden Kanälen.');
        }
        details.get(a.mediaKey)!.channels = 2;
        paired.set(a, b);
        paired.set(b, a);
        secondary.add(cut.track);
        rightChannels.add(a);
      }
    }
    for (const [next, previous] of predecessors) {
      const peer = paired.get(next);
      if (peer ? paired.get(previous) !== predecessors.get(peer) : paired.has(previous)) unsupportedChannels();
    }
    const seen = new Set<PhysicalCut>();
    for (const cut of cuts) {
      context = cut.context;
      const file = details.get(cut.item.mediaKey)!;
      if (!paired.has(cut.item) && cut.channel && (cut.channel === 2 || file.channels === 2)) unsupportedChannels();
      if (seen.has(cut)) continue;
      const group = [cut];
      seen.add(cut);
      for (const current of group) {
        for (const other of current.neighbors) {
          if (!seen.has(other)) {
            seen.add(other);
            group.push(other);
          }
        }
      }
      const remaining = group.filter(c => !rightChannels.has(c.item));
      if (remaining.length > 1) {
        const key = 'link-' + seen.size;
        for (const member of remaining) member.item.linkGroup = key;
      }
    }
    context = names[index] + ' · ';
    if (!cuts.length) fail('No audio or video clips found.', 'Keine Audio- oder Videoclips gefunden.');
    if (rightChannels.size) {
      for (const lane of secondary) lane.clips = lane.clips.filter(c => !rightChannels.has(c));
      result.tracks = result.tracks.filter(t => !secondary.has(t) || t.clips.length);
      warn('Matching stereo pairs are joined. Relink each pair to its stereo file.',
        'Übereinstimmende Stereopaare werden zusammengeführt. Jedes Paar seiner Stereodatei zuweisen.');
    }
    if (!result.media.some(m => m.kind === 'Video')) result.tracks = result.tracks.filter(t => t.kind !== 'Video');
    if (one(seq, 'duration')) {
      const length = seconds(integer(value(seq, 'duration')), fps);
      if (length < result.duration - epsilon) invalid();
      result.duration = length;
    }
    restoreXmlGain(result, warn);
    result.warnings = [...warnings];
    return result;
  }
  return {names, read};
}
