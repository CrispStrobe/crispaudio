import {expandPremiere, type PremiereSpan, type ParsedSequence} from './expandPremiere';
import {openPremiereGraph} from './inspectPremiere';
import type {CutItem, CutKind, CutMedia, CutTimeline, CutTrack} from './model';
import {premiereSeconds as seconds, premiereTicksPerSecond as hz} from './premiereTime';
import {xmemlRate} from './xmemlTime';

const maxTicks = 7n * 86400n * hz;

export type PremiereNests = 'render' | 'expand';
type Translate = (en: string, de: string) => string;

function indexProject(graph: Awaited<ReturnType<typeof openPremiereGraph>>) {
  const sequences = new Map(graph.report.sequences.map(s => [s.key, s]));
  const media = new Map(graph.report.media.map(m => [m.key, m]));
  return {...graph, sequences, media};
}

/** Inspect the selected sequence on one bounded graph. The default keeps
 * separate render references. Expansion is all-or-nothing and opt-in. */
export async function readPremiere(
  file: Blob, sequenceKey: string, language: 'en' | 'de' = 'en', nests: PremiereNests = 'render',
): Promise<CutTimeline> {
  const graph = indexProject(await openPremiereGraph(file));
  const tr: Translate = (en, de) => language === 'de' ? de : en;
  const visiting = new Set<string>(), checked = new Set<string>();
  function checkDependency(key: string) {
    if (checked.has(key)) return;
    if (visiting.has(key)) throw new Error(tr('Cyclic sequence reference.', 'Zyklischer Sequenzverweis.'));
    visiting.add(key);
    for (const nested of graph.sequences.get(key)?.nestedSequenceKeys ?? []) checkDependency(nested);
    visiting.delete(key);
    checked.add(key);
  }
  checkDependency(sequenceKey);
  const load = (key: string) => readSequence(graph, key, tr, nests, key === sequenceKey);
  const root = load(sequenceKey);
  if (nests === 'render' || checked.size === 1) return root.edit;
  if (graph.report.warnings.includes('multicam')) {
    throw new Error(tr('Check multicam selections in Premiere and use nested renders.',
      'Multicam-Auswahl in Premiere prüfen und Untersequenzen als Renderdateien verwenden.'));
  }
  return expandPremiere(root, load, tr, graph.limit);
}

function readSequence(
  graph: ReturnType<typeof indexProject>, sequenceKey: string, tr: Translate, nests: PremiereNests, root: boolean,
): ParsedSequence {
  const {report, objects, sequences, media, one, many, read, resolve, objectKey, limit} = graph;
  const spans = new Map<CutItem, PremiereSpan>();
  let extent = 0n;
  let context = '';
  const warnings = new Set<string>();
  function warn(en: string, de: string) {
    warnings.add(tr(en, de));
  }
  function fail(en: string, de: string): never {
    throw new Error(context + tr(en, de));
  }
  function invalid(): never {
    return fail('Missing or ambiguous Premiere cut data.', 'Fehlende oder mehrdeutige Premiere-Schnittdaten.');
  }
  function target(node: Element | undefined, tag: string): Element {
    const item = resolve(node);
    if (item?.tagName !== tag) invalid();
    return item;
  }
  function list(container: Element | undefined, tag: string) {
    const entries = many(container);
    // Earlier projects may omit array indices. Do not guess the lane order
    // when explicit indices conflict with the order in the document.
    for (const [i, child] of entries.entries()) {
      const index = child.getAttribute('Index');
      if (child.tagName !== tag || (index !== null && index !== String(i))) invalid();
    }
    return entries;
  }
  function ticks(value: string): bigint {
    if (!/^\d{1,18}$/.test(value) || BigInt(value) > maxTicks) {
      fail('Invalid or out-of-range time. Use nonnegative ticks up to seven days.',
        'Ungültige Zeitangabe. Nichtnegative Tickzahlen bis zu sieben Tagen verwenden.');
    }
    return BigInt(value);
  }
  function flag(node: Element | undefined, tag: string) {
    if (!one(node, tag)) return false;
    const value = read(node, tag);
    if (/^(1|true)$/i.test(value)) return true;
    if (/^(0|false)$/i.test(value)) return false;
    return invalid();
  }
  function rate(value: string, kind: CutKind) {
    const unit = ticks(value);
    if (!unit) invalid();
    const fps = Number(hz) / Number(unit);
    if (kind === 'Audio') {
      if (!Number.isInteger(fps) || fps < 8000 || fps > 384000) invalid();
      return fps;
    }
    try { return xmemlRate(fps).fps; }
    catch { return fail('Unsupported picture rate.', 'Nicht unterstützte Bildrate.'); }
  }
  function dimensions(node: Element | undefined) {
    const rect = read(node, 'FrameRect');
    if (!rect) return {};
    const match = /^0,0,([1-9]\d{0,4}),([1-9]\d{0,4})$/.exec(rect);
    if (!match || +match[1] > 32768 || +match[2] > 32768) invalid();
    return {width: +match[1], height: +match[2]};
  }

  const sequence = sequences.get(sequenceKey);
  const node = objects.get(sequenceKey);
  if (!sequence || !node) invalid();
  context = (sequence.name || sequence.key) + ' · ';
  if (sequence.unresolved) invalid();
  if (sequence.clipItems > 10000 || sequence.mediaKeys.length > 512 ||
      sequence.videoTracks > 32 || sequence.audioTracks + sequence.videoTracks > 128) limit();
  const result: CutTimeline = {
    name: sequence.name || sequenceKey, globalStart: seconds(ticks(sequence.zeroPointTicks ?? '0')), duration: 0,
    tracks: [], media: [], markers: [], warnings: [],
  };
  const props = one(node, 'Node', 'Properties');
  const display = read(props, 'MZ.Sequence.VideoTimeDisplayFormat');
  if (root && (one(props, 'MZ.InPoint') || one(props, 'MZ.OutPoint'))) {
    warn('The entire sequence is included, even outside its in/out selection.',
      'Enthalten ist die gesamte Sequenz einschließlich der Bereiche außerhalb der In-/Out-Auswahl.');
  }
  const cuts = new Map<Element, CutItem>();
  const sources = new Map<string, CutMedia>();
  warn('Cuts only. Check the mix and picture against a render. Effects, motion, automation, solo, routing, source markers and track locks are omitted.',
    'Nur Schnitte. Mischung und Bild mit einem Render vergleichen. Effekte, Bewegung, Automation, Solo, Routing, Quellmarker und Spursperren entfallen.');
  if (report.warnings.includes('multicam')) warn('Multicam selections are omitted. Check the visible tracks.',
    'Multicam-Auswahl entfällt. Sichtbare Spuren prüfen.');
  if (report.warnings.includes('captions')) warn('Captions are omitted.', 'Untertitel entfallen.');

  function manualLink() {
    warn('Assign original media manually for offline, proxy, missing or conflicting references.',
      'Bei Offline-, Proxy-, fehlenden oder widersprüchlichen Verweisen Originale manuell zuweisen.');
  }
  function channelsUnsupported(): never {
    return fail('Only whole mono and stereo sources are supported.', 'Nur vollständige Mono- und Stereoquellen werden unterstützt.');
  }
  function channels(owner: Element | undefined) {
    const layout = read(owner, 'AudioChannelLayout', 4096);
    if (!layout) return;
    let labels;
    try { labels = JSON.parse(layout); } catch { invalid(); }
    if (!Array.isArray(labels)) invalid();
    if (labels.length === 1 && labels[0]?.channellabel === 0) return 1;
    if (labels.length === 2 && labels[0]?.channellabel === 100 && labels[1]?.channellabel === 101) return 2;
    return channelsUnsupported();
  }
  function audioChannels(clip: Element, source: Element, stream?: Element) {
    const count = channels(clip), original = channels(stream);
    const refs = list(one(clip, 'SecondaryContents'), 'SecondaryContentItem');
    const index = read(clip, 'SecondaryIndex');
    if ((index && index !== '0') || refs.length > 2 || (count && original && count !== original) ||
        (refs.length && (count ?? original ?? refs.length) !== refs.length)) channelsUnsupported();
    for (const [i, ref] of refs.entries()) {
      const secondary = target(ref, 'SecondaryContent');
      if (resolve(one(secondary, 'Content')) !== source || read(secondary, 'ChannelIndex') !== String(i)) channelsUnsupported();
    }
    return count ?? original ?? (refs.length || undefined);
  }

  function sourceFor(kind: CutKind, clip: Element, source: Element, out: bigint) {
    const nested = source.tagName === kind + 'SequenceSource';
    if (!nested && source.tagName !== kind + 'MediaSource') invalid();
    const body = one(source, nested ? 'SequenceSource' : 'MediaSource');
    if (one(source, nested ? 'MediaSource' : 'SequenceSource')) invalid();
    const content = one(body, 'Content');
    if (one(content, 'StartBoundary') || one(content, 'EndBoundary')) {
      fail('Source boundary overrides are unsupported.', 'Abweichende Quellgrenzen werden nicht unterstützt.');
    }
    const item = target(one(body, nested ? 'Sequence' : 'Media'), nested ? 'Sequence' : 'Media');
    const id = objectKey(item)!;
    const key = (nested ? 'nested:' : 'media:') + kind + ':' + id;
    const streamRef = nested ? undefined : one(item, kind + 'Stream');
    const stream = streamRef ? target(streamRef, kind + 'Stream') : undefined;
    if (flag(stream, 'IsFrameRateOverridden')) fail('Reinterpreted rates are unsupported.', 'Geänderte Quellbildraten werden nicht unterstützt.');
    const channelCount = kind === 'Audio' ? audioChannels(clip, source, stream) : undefined;
    const still = !nested && kind === 'Video' && flag(stream, 'IsStill');
    const streamLength = read(stream, 'Duration'), sourceLength = read(source, 'OriginalDuration');
    if ((streamLength && out > ticks(streamLength)) || (sourceLength && out > ticks(sourceLength))) {
      fail('Cut extends past the source.', 'Schnitt liegt hinter dem Quellende.');
    }
    const length = streamLength || sourceLength;
    const duration = length && !still ? seconds(ticks(length)) : undefined;
    const proxy = one(content, 'ProxyMedia');
    const previous = sources.get(key);
    if (previous) {
      if (previous.channels !== channelCount || previous.duration !== duration) invalid();
      // A second wrapper can point at the same master with a different proxy.
      // Withhold the automatic match regardless of wrapper order.
      if (proxy && previous.url) {
        delete previous.url;
        manualLink();
      }
      return {reference: previous, still, child: nested ? id : undefined};
    }
    if (sources.size >= 512) limit();
    const reference: CutMedia = {kind, key, name: '', channels: channelCount, duration};
    if (nested) {
      const child = sequences.get(id)!;
      reference.name = 'Render · ' + (child.name || id) + ' [' + (report.sequences.indexOf(child) + 1) + ']';
      if (nests === 'render') warn('Nested edits need separate renders of the entire child sequence from zero. Relink picture and sound independently.',
        'Verschachtelte Schnitte erfordern separate Render der vollständigen Untersequenz ab null. Bild und Ton einzeln zuweisen.');
    } else {
      const record = media.get(id)!;
      const path = record.filePath || record.actualMediaFilePath || record.relativePaths[0] || '';
      if (/^\d+$|\.aepx?$|\.mogrt$|^dynamiclink:/i.test(path) || flag(item, 'Infinite') && !still) {
        fail('Render generators, graphics and Dynamic Link items before import.',
          'Generatoren, Grafiken und Dynamic-Link-Elemente vor dem Import rendern.');
      }
      reference.name = record.title || path.split(/[\\/]/).pop() || id;
      if (still) {
        reference.name = tr('Still', 'Standbild') + ' · ' + reference.name;
        warn('Relink stills to held video renders. Each use starts at zero, ignoring Premiere’s artificial still offset.',
          'Standbilder als Video mit stehendem Bild zuweisen. Jede Verwendung beginnt bei null, der künstliche Premiere-Versatz entfällt.');
      } else if (!path || record.proxy || proxy || (record.offlineReason && record.offlineReason !== '0') ||
          (record.filePath && record.actualMediaFilePath && record.filePath !== record.actualMediaFilePath) ||
          (!record.filePath && !record.actualMediaFilePath && record.relativePaths.length !== 1)) {
        manualLink();
      } else reference.url = path;
      const unit = read(stream, 'FrameRate');
      if (kind === 'Audio' && unit) reference.sampleRate = rate(unit, kind);
      if (kind === 'Video') {
        Object.assign(reference, dimensions(stream));
        if (unit) reference.sourceRate = rate(unit, kind);
      }
    }
    result.media.push(reference);
    sources.set(key, reference);
    return {reference, still, child: nested ? id : undefined};
  }

  // Audio track mute is normally on the fader in the component chain.
  // A static current value cannot stand in for an automated mute.
  function faderMuted(track: Element) {
    const chainRef = one(track, 'AudioTrack', 'ComponentOwner', 'Components');
    if (!chainRef) return false;
    const chain = target(chainRef, 'AudioComponentChain');
    for (const ref of many(one(chain, 'ComponentChain', 'Components'), 'Component')) {
      const component = resolve(ref);
      if (!component) invalid();
      if (component.tagName !== 'AudioFader') continue;
      for (const param of many(one(component, 'AudioComponent', 'Component', 'Params'), 'Param')) {
        const field = target(param, 'AudioComponentParam');
        if (read(field, 'Name') !== 'Mute') continue;
        const start = read(field, 'StartKeyframe').split(',')[1];
        const muted = flag(field, 'CurrentValue');
        if (one(field, 'Keyframes') || (start && start !== String(muted))) {
          fail('Automated track mute is unsupported.', 'Automatisierte Stummschaltung wird nicht unterstützt.');
        }
        return muted;
      }
    }
    return false;
  }

  function transition(): never {
    return fail('Premiere transitions are unsupported. Export a cuts-only sequence.',
      'Premiere-Übergänge werden nicht unterstützt. Eine Sequenz mit harten Schnitten exportieren.');
  }
  function lane(kind: CutKind, ref: Element, index: number) {
    const track = target(ref, kind + 'ClipTrack');
    const body = one(track, 'ClipTrack');
    if (!body) invalid();
    const info = one(body, 'Track');
    const position = read(info, 'Index');
    if (position && position !== String(index)) invalid();
    const name = read(one(info, 'Node', 'Properties'), 'MZ.TrackName') || kind + ' ' + (index + 1);
    const enabled = !flag(info, 'IsMuted') && !(kind === 'Audio' && faderMuted(track));
    const row: CutTrack = {kind, name, enabled, clips: []};
    result.tracks.push(row);
    context = result.name + ' · ' + name + ' · ';
    if (many(one(body, 'TransitionItems', 'TrackItems')).length) transition();
    let previousEnd = 0n;
    for (const [i, ref] of list(one(body, 'ClipItems', 'TrackItems'), 'TrackItem').entries()) {
      context = result.name + ' · ' + name + ' · ' + (i + 1) + ' · ';
      const item = target(ref, kind + 'ClipTrackItem');
      if (cuts.has(item)) invalid();
      const entry = one(item, 'ClipTrackItem');
      if (flag(entry, 'IsMuted')) fail('Disabled clips are unsupported.', 'Deaktivierte Clips werden nicht unterstützt.');
      if (one(entry, 'HeadTransition') || one(entry, 'TailTransition')) transition();
      const record = one(entry, 'TrackItem');
      const start = one(record, 'Start') ? ticks(read(record, 'Start')) : 0n;
      const end = ticks(read(record, 'End'));
      if (start < previousEnd) fail('Overlapping or unordered clips on one track.', 'Überlappende oder unsortierte Clips auf einer Spur.');
      previousEnd = end;
      const sub = target(one(entry, 'SubClip'), 'SubClip');
      if (kind === 'Audio' && (read(sub, 'OrigChGrp') || '0') !== '0') channelsUnsupported();
      const clip = target(one(sub, 'Clip'), kind + 'Clip');
      const data = one(clip, 'Clip');
      const input = ticks(read(data, 'InPoint')), output = ticks(read(data, 'OutPoint'));
      if (one(data, 'TimeRemapping') || one(data, 'PlaybackSpeed') && !/^1(\.0+)?$/.test(read(data, 'PlaybackSpeed')) ||
          output <= input || output - input !== end - start) {
        fail('Retiming and unequal source and record durations are unsupported.',
          'Zeitänderungen und abweichende Schnittdauern in Quelle und Sequenz werden nicht unterstützt.');
      }
      const source = resolve(one(data, 'Source'));
      if (!source) invalid();
      const {reference, still, child} = sourceFor(kind, clip, source, output);
      const cut: CutItem = {
        name: read(sub, 'Name') || reference.name, mediaKey: reference.key,
        startTime: seconds(start), duration: seconds(end - start), sourceOffset: still ? 0 : seconds(input),
      };
      if (cut.startTime + cut.duration <= cut.startTime || cut.sourceOffset + cut.duration <= cut.sourceOffset) invalid();
      if (nests === 'expand') spans.set(cut, {start, end, input, child, still, reference});
      cuts.set(item, cut);
      row.clips.push(cut);
      if (end > extent) extent = end;
    }
  }

  const groups = new Set<CutKind>();
  for (const pair of list(one(node, 'TrackGroups'), 'TrackGroup')) {
    const group = resolve(one(pair, 'Second'));
    if (group?.tagName === 'DataTrackGroup') continue;
    if (!group || !['VideoTrackGroup', 'AudioTrackGroup'].includes(group.tagName)) invalid();
    const kind = group.tagName === 'VideoTrackGroup' ? 'Video' : 'Audio';
    if (groups.has(kind)) invalid();
    groups.add(kind);
    const info = one(group, 'TrackGroup');
    const unit = read(info, 'FrameRate');
    if (kind === 'Video') {
      result.frameRate = rate(unit, kind);
      Object.assign(result, dimensions(group));
      if (display === '102' || display === '106') {
        if (result.frameRate !== (display === '102' ? 30000 : 60000) / 1001) invalid();
        result.dropFrame = true;
      } else if (display) result.dropFrame = false;
    } else if (unit) result.sampleRate = rate(unit, kind);
    for (const [i, ref] of list(one(info, 'Tracks'), 'Track').entries()) lane(kind, ref, i);
  }
  context = result.name + ' · ';
  if (!cuts.size) fail('No audio or video clips found.', 'Keine Audio- oder Videoclips gefunden.');
  if (cuts.size !== sequence.clipItems) invalid();
  if (!result.media.some(m => m.kind === 'Video')) result.tracks = result.tracks.filter(t => t.kind !== 'Video');

  // A link is explicit, local to this sequence and may describe a split edit.
  // Coinciding intervals or filenames alone never create a link.
  for (const ref of list(one(node, 'PersistentGroupContainer', 'LinkContainer', 'Links'), 'Link')) {
    const link = target(ref, 'Link');
    const refs = list(one(link, 'TrackItemGroup', 'TrackItems'), 'TrackItem');
    if (refs.length < 2) invalid();
    const members: PremiereSpan[] = [];
    for (const member of refs) {
      const item = resolve(member);
      const cut = item && cuts.get(item);
      if (!cut || cut.linkGroup) fail('Broken or ambiguous clip link.', 'Fehlerhafte oder mehrdeutige Clip-Verknüpfung.');
      cut.linkGroup = objectKey(link);
      if (nests === 'expand') members.push(spans.get(cut)!);
    }
    const [a, b] = members;
    if (members.length === 2 && a.child && a.child === b.child && a.reference.kind !== b.reference.kind) {
      a.paired = b.paired = true;
    }
  }

  const markerRef = one(node, 'MarkerOwner', 'Markers');
  if (root && markerRef) {
    const owner = target(markerRef, 'Markers');
    const entries = list(one(owner, 'Markers'), 'Marker');
    if (entries.length > 2000) limit();
    const seen = new Set<Element>();
    for (const entry of entries) {
      const marker = target(one(entry, 'Second'), 'Marker');
      if (seen.has(marker)) invalid();
      seen.add(marker);
      let data;
      try { data = JSON.parse(read(marker, 'DVAMarker', 16384)).DVAMarker; }
      catch { return invalid(); }
      if (!data || data.mMarkerID && data.mMarkerID !== read(entry, 'First')) invalid();
      const name = data.mName ?? '';
      if (typeof name !== 'string' || name.length > 512) invalid();
      const start = markerTime(data.mStartTime?.ticks);
      const length = data.mDuration === undefined ? 0n : markerTime(data.mDuration?.ticks);
      if (start + length > maxTicks) invalid();
      result.markers.push({name, start: seconds(start), duration: seconds(length)});
    }
    result.markers.sort((a, b) => a.start - b.start);
    if (entries.length) warn('Sequence markers retain names and ranges only.', 'Sequenzmarker behalten nur Namen und Zeitbereiche.');
  }
  function markerTime(value: unknown) {
    // JSON numbers above the safe integer range may already have rounded.
    if (typeof value !== 'string' && !Number.isSafeInteger(value)) invalid();
    return ticks(String(value));
  }
  result.duration = seconds(extent);
  result.warnings = [...warnings];
  return {edit: result, extent, spans};
}
