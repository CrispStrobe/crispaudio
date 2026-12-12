import {captionFrame, captionText, validCaptions} from './fcpxmlCaptions';
import {buildFcpxHierarchy} from './fcpxmlHierarchy';
import { parseFcpxTime } from './fcpxmlTime';
import { readFcpxVolume, trimFcpxVolume } from './fcpxmlLevels';
import type { CutCaption, CutContainer, CutItem, CutKind, CutMedia, CutTimeline, CutTrack } from './model';
import { supportsDropFrame } from './xmemlTime';
import { children, preflight } from './xmlPreflight';
import { restoreXmlGain } from './xmlGain';

const epsilon = 1e-9;
const maxSeconds = 7 * 86400;
const mediaTags = ['asset-clip', 'audio', 'video'];
const sequenceRates = new Map([
  ['32k', 32000], ['44.1k', 44100], ['48k', 48000], ['88.2k', 88200],
  ['96k', 96000], ['176.4k', 176400], ['192k', 192000],
]);

// Each lane is relative to its containing storyline. A compound's internal
// lane +1 must paint above its own primary edit but below an outer lane +1.
type Lane = number[];
function order(a: Lane, b: Lane) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    if (delta) return delta;
  }
  return 0;
}

interface Scope {
  // A contained edit inherits trims in record time. An anchor inherits its
  // base's *enclosing* scope instead and may outlast the base edit.
  trim?: {from: number; to: number};
  enabled: boolean;
  audio: boolean;
  video: boolean;
  gain: number;
  parent?: number;
  angleMarkers?: Map<Element, Set<string>>;
}

/** Only the selected project's primary storyline is interpreted. Sequences
 * and angles inside media resources are definitions, never additional projects. */
export function openFcpxml(text: string, language: 'en' | 'de' = 'en') {
  const tr = (en: string, de: string) => language === 'de' ? de : en;
  let context = '';
  function fail(en: string, de: string): never {
    throw new Error(context + tr(en, de));
  }
  function invalid(): never {
    return fail('Invalid or unsupported FCPXML (1.9–1.11).', 'Ungültiges oder nicht unterstütztes FCPXML (1.9–1.11).');
  }
  function limit(): never {
    return fail('This FCPXML exceeds the import limits.', 'Diese FCPXML-Datei überschreitet die Importgrenzen.');
  }
  function one(parent: Element, tag: string): Element | undefined {
    const matches = children(parent, tag);
    if (matches.length > 1) invalid();
    return matches[0];
  }
  function attr(el: Element | undefined, key: string, max = 512) {
    const value = el?.getAttribute(key) ?? '';
    if (value.length > max) limit();
    return value;
  }
  function positive(el: Element | undefined, key: string) {
    if (!el?.hasAttribute(key)) return;
    const s = attr(el, key);
    if (!/^\d+$/.test(s) || !Number.isSafeInteger(+s) || +s <= 0) invalid();
    return +s;
  }
  function flag(el: Element, key: string, fallback: boolean) {
    if (!el.hasAttribute(key)) return fallback;
    const value = attr(el, key);
    if (value !== '1' && value !== '0') invalid();
    return value === '1';
  }
  function time(el: Element, key: string, fallback?: number) {
    if (!el.hasAttribute(key)) return fallback ?? invalid();
    let n: number;
    try { n = parseFcpxTime(attr(el, key)); }
    catch { return invalid(); }
    if (Math.abs(n) > maxSeconds) limit();
    return n;
  }
  function rate(format: Element) {
    const fps = 1 / time(format, 'frameDuration');
    if (!(fps >= 1 && fps <= 120)) invalid();
    // Normalize the last bit of reciprocals for menu labels and exact comparisons.
    for (const expected of [Math.round(fps), 24000/1001, 30000/1001, 60000/1001]) {
      if (Math.abs(fps - expected) < 1e-12) return expected;
    }
    return fps;
  }
  function dropFrame(el: Element, fps?: number) {
    const display = attr(el, 'tcFormat');
    if (!display || display === 'NDF') return false;
    if (display !== 'DF' || !supportsDropFrame(fps)) invalid();
    return true;
  }

  const xml = text.replace(/^\uFEFF/, '');
  preflight(xml, 'fcpxml', invalid, limit);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root.tagName !== 'fcpxml' || !['1.9', '1.10', '1.11'].includes(attr(root, 'version')) ||
    doc.querySelector('parsererror')) invalid();

  const resources = new Map<string, Element>();
  for (const item of children(one(root, 'resources'))) {
    if (resources.size >= 4096) limit();
    const key = attr(item, 'id');
    if (!key || resources.has(key)) invalid();
    resources.set(key, item);
  }
  function resource(id: string, type: 'format' | 'asset' | 'media') {
    const el = resources.get(id);
    if (el?.tagName !== type) fail('Missing or mismatched FCPXML resource.', 'Fehlende oder unpassende FCPXML-Ressource.');
    return el;
  }
  const projects: Element[] = [];
  function discover(node: Element) {
    for (const child of children(node)) {
      if (child.tagName === 'project') projects.push(child);
      if (child.tagName === 'event' || child.tagName === 'library') discover(child);
    }
  }
  discover(root);
  if (!projects.length) fail('No FCPXML projects found.', 'Keine FCPXML-Projekte gefunden.');
  if (projects.length > 128) limit();
  const names = projects.map((el, i) => attr(el, 'name') || tr('Project ', 'Projekt ') + (i + 1));

  function hierarchy(index: number, name?: string, paths?: Map<string, string>) {
    const sequence = one(projects[index], 'sequence') ?? invalid();
    return buildFcpxHierarchy(attr(root, 'version'), sequence, resources, name, paths);
  }
  function readProject(index: number, checkAngles?: Element[]): CutTimeline {
    context = '';
    if (!Number.isInteger(index) || !projects[index]) invalid();
    const prefix = names[index] + ' · ';
    context = prefix;
    const warnings = new Set<string>();
    const assets: string[] = [];
    let canReturn = true;
    let keyframed = false;
    const byRole = new Map<string, CutCaption[]>();
    let captionCount = 0;
    function levelWarning(en: string, de: string) {
      canReturn = false;
      warn(en, de);
    }
    function warn(en: string, de: string) {
      if (warnings.size < 63) warnings.add(context + tr(en, de));
      else warnings.add(tr('Additional warnings omitted.', 'Weitere Hinweise ausgeblendet.'));
    }
    const seq = one(projects[index], 'sequence') ?? invalid();
    const spine = one(seq, 'spine') ?? invalid();
    const format = resource(attr(seq, 'format'), 'format');
    if (children(seq).some(c => !['spine', 'note', 'metadata'].includes(c.tagName)) ||
        time(spine, 'offset', 0) !== 0 || (attr(spine, 'lane') || '0') !== '0' ||
        (spine.hasAttribute('format') && attr(spine, 'format') !== attr(seq, 'format'))) invalid();
    const frameRate = rate(format);
    const globalStart = time(seq, 'tcStart', 0);
    if (globalStart < 0) invalid();
    const sampleRate = seq.hasAttribute('audioRate') ? sequenceRates.get(attr(seq, 'audioRate')) ?? invalid() : undefined;
    const result: CutTimeline = {
      name: names[index], frameRate, globalStart, sampleRate, dropFrame: dropFrame(seq, frameRate),
      width: positive(format, 'width'), height: positive(format, 'height'),
      duration: 0, media: [], tracks: [], markers: [], warnings: [],
    };
    if (attr(seq, 'audioLayout') === 'surround') warn('Surround routing is omitted.', 'Surround-Routing entfällt.');

    function channels(): never {
      return fail('Only complete mono or stereo sources are supported.', 'Nur vollständige Mono- oder Stereoquellen werden unterstützt.');
    }
    const byAsset = {Audio: new Map<Element, CutMedia>(), Video: new Map<Element, CutMedia>()};
    function source(asset: Element, kind: CutKind, clip: Element) {
      let media = byAsset[kind].get(asset);
      if (!media) {
        if (result.media.length >= 512) limit();
        const sourceFormat = asset.hasAttribute('format') ? resource(attr(asset, 'format'), 'format') : undefined;
        const sourceRate = sourceFormat?.hasAttribute('frameDuration') ? rate(sourceFormat) : undefined;
        const reps = children(asset, 'media-rep').filter(r => {
          const rep = attr(r, 'kind') || 'original-media';
          if (!['original-media', 'proxy-media'].includes(rep)) invalid();
          return rep === 'original-media';
        });
        if (reps.length > 1 || asset.hasAttribute('src')) invalid();
        const url = attr(reps[0], 'src', 8192);
        const reel = children(one(asset, 'metadata'), 'md').filter(md => attr(md, 'key') === 'com.apple.proapps.studio.reel');
        if (reel.length > 1) invalid();
        media = {
          key: 'media-' + result.media.length, kind, name: attr(asset, 'name') || attr(clip, 'name') || attr(asset, 'id'),
          sourceStart: time(asset, 'start', 0), sourceRate, reel: attr(reel[0], 'value') || undefined,
        };
        // Proxy media and generated placeholder paths must never auto-match an original.
        if (url && !url.startsWith('file:///__CrispAudio_Offline__/')) media.url = url;
        else warn('Assign the original local file.', 'Lokale Originaldatei zuweisen.');
        if (asset.hasAttribute('duration')) {
          media.duration = time(asset, 'duration');
          if (media.duration <= 0) invalid();
        }
        if (kind === 'Video') {
          if ((positive(asset, 'videoSources') ?? 1) !== 1) invalid();
          media.width = positive(sourceFormat, 'width');
          media.height = positive(sourceFormat, 'height');
        } else {
          media.sampleRate = positive(asset, 'audioRate');
          media.channels = positive(asset, 'audioChannels');
          if ((positive(asset, 'audioSources') ?? 1) !== 1 || (media.channels ?? 1) > 2) channels();
        }
        assets.push(attr(asset, 'id'));
        result.media.push(media);
        byAsset[kind].set(asset, media);
      }
      if (clip.hasAttribute('tcFormat')) {
        const drop = dropFrame(clip, media.sourceRate);
        if (media.sourceDropFrame !== undefined && media.sourceDropFrame !== drop) invalid();
        media.sourceDropFrame = drop;
      }
      if (clip.hasAttribute('tcStart') && time(clip, 'tcStart') !== media.sourceStart) {
        warn('Uses the asset timecode. The separate clip clock is omitted.', 'Es gilt der Datei-Timecode. Die separate Clip-Zeit entfällt.');
      }
      return media;
    }

    const lanes = new Map<string, {lane: Lane; track: CutTrack}>();
    let items = 0, cuts = 0;
    const emittedByKind = {Video: 0, Audio: 0};
    function add(kind: CutKind, path: Lane, role: string, enabled: boolean, media: CutMedia, item: CutItem) {
      if (++cuts > 10000) limit();
      const end = item.startTime + item.duration;
      if (item.startTime < -epsilon || item.duration <= 0 || end > maxSeconds + epsilon ||
          item.sourceOffset < -epsilon || item.sourceOffset + item.duration > (media.duration ?? maxSeconds) + epsilon) {
        fail('Cut lies outside the media or timeline.', 'Schnitt liegt außerhalb des Mediums oder der Zeitleiste.');
      }
      item.sourceOffset = Math.max(0, item.sourceOffset);
      item.startTime = Math.max(0, item.startTime);
      result.duration = Math.max(result.duration, end);
      const lane = path.slice();
      while (lane.length > 1 && lane.at(-1) === 0) lane.pop();
      const key = JSON.stringify([kind, lane, enabled, role]);
      let bucket = lanes.get(key);
      if (!bucket) {
        if (lanes.size >= 128) limit();
        const name = role || kind[0] + lane.map(n => Math.abs(n) + (kind === 'Video' || n === 0 ? 1 : 0)).join('.');
        bucket = {lane, track: {kind, name, enabled, clips: []}};
        lanes.set(key, bucket);
      }
      bucket.track.clips.push(item);
      emittedByKind[kind]++;
    }
    function marker(el: Element, record: number, start: number, length: number, scope: Scope) {
      const offset = time(el, 'start') - start, duration = time(el, 'duration', 0);
      const at = record + offset;
      if (duration < 0 || (!scope.trim && at + duration > maxSeconds)) invalid();
      if (offset < -epsilon || offset >= length + epsilon ||
          (scope.trim && (at < scope.trim.from - epsilon || at >= scope.trim.to - epsilon))) {
        warn('A marker outside the selected trim is omitted.', 'Ein Marker außerhalb des Ausschnitts entfällt.');
        return;
      }
      if (el.tagName === 'chapter-marker' || el.hasAttribute('completed') || el.hasAttribute('note')) {
        warn('Only the marker name and range are retained.', 'Nur Markername und -bereich bleiben erhalten.');
      }
      const span = scope.trim ? Math.min(duration, scope.trim.to - at) : duration;
      if (span < duration - epsilon) warn('Region ends at the container trim.', 'Bereich endet am Ausschnitt des Containers.');
      // Split angles may both reference the same compound. Keep two authored
      // markers with identical text and time, but avoid duplicating a single
      // source marker reached by both components at the same record position.
      if (scope.angleMarkers) {
        const seen = scope.angleMarkers.get(el) ?? new Set<string>();
        const key = Math.round(at / epsilon) + '/' + Math.round(span / epsilon);
        if (seen.has(key)) return;
        seen.add(key);
        scope.angleMarkers.set(el, seen);
      }
      if (result.markers.length >= 2000) limit();
      result.markers.push({name: attr(el, 'value'), start: Math.max(0, at), duration: span});
    }
    function unsupported(el: Element): never {
      const tag = el.tagName.slice(0, 80);
      return fail('Unsupported story element or timing change (' + tag + ').',
        'Nicht unterstütztes Story-Element oder Zeitänderung (' + tag + ').');
    }
    const active = new Set<Element>();
    let visits = 0;
    // The XML preflight bounds the source tree. A small graph can still
    // expand exponentially, including through gaps or discarded annotations.
    function charge(el: Element) {
      visits += 1 + el.childElementCount;
      if (visits > 200000) limit();
    }
    function sameRate(el: Element) {
      if (el.hasAttribute('format') && rate(resource(attr(el, 'format'), 'format')) !== frameRate) {
        fail('Different storyline frame rates are unsupported.', 'Unterschiedliche Bildraten der Handlungen werden nicht unterstützt.');
      }
    }
    function laneOf(el: Element) {
      const raw = attr(el, 'lane') || '0';
      if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(+raw)) invalid();
      return +raw;
    }
    function serial(list: Element, zero: number, lane: Lane, scope: Scope, depth: number, origin = 0, length?: number) {
      charge(list);
      sameRate(list);
      if (list.hasAttribute('start') || list.hasAttribute('duration') || !list.firstElementChild) unsupported(list);
      let cursor = zero + origin;
      const here = context;
      for (const child of children(list)) {
        if (laneOf(child) !== 0) invalid();
        const record = zero + time(child, 'offset', 0);
        if (record < cursor - epsilon) fail('Overlapping primary storyline.', 'Überlappung in der primären Handlung.');
        cursor = story(child, record, lane, scope, depth);
        if (length !== undefined && cursor > zero + origin + length + epsilon) invalid();
        context = here;
      }
      return cursor;
    }
    function compound(el: Element, zero: number, start: number, length: number, lane: Lane, scope: Scope, depth: number) {
      const media = resource(attr(el, 'ref'), 'media');
      if (active.has(media)) fail('Cyclic compound reference.', 'Zyklischer Verweis auf einen zusammengesetzten Clip.');
      charge(media);
      const sequence = one(media, 'sequence');
      if (!sequence || media.childElementCount !== 1 || media.hasAttribute('projectRef')) unsupported(el);
      charge(sequence);
      const nested = one(sequence, 'spine');
      if (!nested || !sequence.hasAttribute('format') || !sequence.hasAttribute('duration') ||
          time(nested, 'offset', 0) !== 0 || laneOf(nested) !== 0 ||
          children(sequence).some(c => !['spine', 'note', 'metadata'].includes(c.tagName))) unsupported(el);
      sameRate(sequence);
      dropFrame(sequence, frameRate);
      const origin = time(sequence, 'tcStart', 0), extent = time(sequence, 'duration');
      if (origin < 0 || start < origin - epsilon || start + length > origin + extent + epsilon) {
        fail('Compound trim exceeds its sequence.', 'Ausschnitt überschreitet die zusammengesetzte Sequenz.');
      }
      const select = attr(el, 'srcEnable') || 'all';
      if (!['all', 'audio', 'video'].includes(select)) invalid();
      active.add(media);
      serial(nested, zero, [...lane, 0], {
        ...scope, audio: scope.audio && select !== 'video', video: scope.video && select !== 'audio',
      }, depth + 1, origin, extent);
      active.delete(media);
    }
    // An angle is a serial storyline on the multicam's clock. Visit a shared
    // A/V angle only once so markers and native link groups survive intact.
    // https://developer.apple.com/documentation/professional-video-applications/multicam-media
    function multicam(el: Element, zero: number, start: number, length: number, lane: Lane,
                      scope: Scope, depth: number, container?: CutContainer) {
      const media = resource(attr(el, 'ref'), 'media');
      if (active.has(media)) fail('Cyclic multicam reference.', 'Zyklischer Multicam-Verweis.');
      charge(media);
      const mc = one(media, 'multicam');
      if (!mc || media.childElementCount !== 1 || media.hasAttribute('projectRef') || !mc.hasAttribute('format') ||
          el.hasAttribute('audioAngleID') || el.hasAttribute('videoAngleID') || mc.hasAttribute('start')) unsupported(el);
      charge(mc);
      sameRate(mc);
      dropFrame(mc, frameRate);
      const origin = time(mc, 'tcStart', 0);
      const extent = mc.hasAttribute('duration') ? time(mc, 'duration') : undefined;
      function outside(): never {
        return fail('Multicam trim exceeds its source.', 'Ausschnitt überschreitet die Multicam-Quelle.');
      }
      if (origin < 0 || start < origin - epsilon || start + length > maxSeconds + epsilon ||
          (extent !== undefined && start + length > origin + extent + epsilon)) outside();
      const angles = new Map<string, Element>();
      for (const angle of children(mc)) {
        if (angle.tagName === 'metadata') continue;
        if (angle.tagName !== 'mc-angle') unsupported(angle);
        const id = attr(angle, 'angleID');
        if (!id.trim() || angles.has(id)) invalid();
        angles.set(id, angle);
      }
      function ambiguous(): never {
        return fail('Choose one explicit multicam angle per active component.',
          'Für jede aktive Komponente genau einen Multicam-Winkel angeben.');
      }
      const select = el.getAttribute('srcEnable') ?? 'all';
      if (!['all', 'audio', 'video'].includes(select)) invalid();
      let picture: string | undefined, sound: string | undefined;
      const configured = new Set<string>();
      for (const source of children(el, 'mc-source')) {
        charge(source);
        if (source.firstElementChild || source.attributes.length > 2 ||
            source.getAttributeNames().some(k => !['angleID', 'srcEnable'].includes(k))) {
          unsupported(source);
        }
        const id = attr(source, 'angleID');
        if (!angles.has(id) || configured.has(id)) ambiguous();
        configured.add(id);
        const mode = source.getAttribute('srcEnable') ?? 'all';
        if (!['all', 'audio', 'video', 'none'].includes(mode)) invalid();
        if (mode === 'all' || mode === 'video') {
          if (picture) ambiguous();
          picture = id;
        }
        if (mode === 'all' || mode === 'audio') {
          if (sound) ambiguous();
          sound = id;
        }
      }
      if (select === 'video') sound = undefined;
      if (select === 'audio') picture = undefined;
      if (!picture && !sound) ambiguous();
      if (!scope.video) picture = undefined;
      if (!scope.audio) sound = undefined;
      if (!picture && !sound) return false;
      if (container) {
        if (picture) container.videoAngle = picture;
        if (sound) container.audioAngle = sound;
      }
      active.add(media);
      const angleMarkers = scope.angleMarkers ?? new Map<Element, Set<string>>();
      for (const id of new Set([picture, sound])) {
        if (!id) continue;
        const before = {...emittedByKind};
        const end = serial(angles.get(id)!, zero, [...lane, 0],
          {...scope, angleMarkers, audio: sound === id, video: picture === id}, depth + 1, origin, extent);
        if (end < zero + start + length - epsilon) outside();
        // Every explicitly selected component must contribute to a visible
        // placement, even if another angle did yield cuts.
        if (container && ((sound === id && before.Audio === emittedByKind.Audio) ||
            (picture === id && before.Video === emittedByKind.Video))) {
          fail('The selected range lacks the requested multicam component.',
            'Die gewählte Multicam-Komponente fehlt im Ausschnitt.');
        }
      }
      active.delete(media);
      return true;
    }
    // https://developer.apple.com/documentation/professional-video-applications/timing-attributes
    function story(el: Element, record: number, lane: Lane, scope: Scope, depth: number, wrapperName?: string): number {
      if (++items > 10000 || depth > 16) limit();
      charge(el);
      const name = attr(el, 'name') || wrapperName;
      const here = prefix + (name || tr('item ', 'Element ') + items) + ' · ';
      context = here;
      const sync = el.tagName === 'sync-clip', mc = el.tagName === 'mc-clip';
      const wrapper = el.tagName === 'clip' || sync, ref = el.tagName === 'ref-clip';
      const asset = mediaTags.includes(el.tagName) ? resource(attr(el, 'ref'), 'asset') : undefined;
      if (!asset && !wrapper && !ref && !mc && el.tagName !== 'gap') unsupported(el);
      if (wrapper || ref || mc) {
        if (!el.hasAttribute('duration') || el.hasAttribute('audioStart') || el.hasAttribute('audioDuration')) unsupported(el);
        sameRate(el);
        dropFrame(el, frameRate);
        if (sync) {
          if (el.hasAttribute('srcEnable') || el.hasAttribute('ref')) unsupported(el);
          if (el.hasAttribute('tcStart')) time(el, 'tcStart');
          const configured = new Set<string>();
          for (const source of children(el, 'sync-source')) {
            const id = attr(source, 'sourceID');
            if (!['storyline', 'connected'].includes(id) || configured.has(id) ||
                source.firstElementChild || source.attributes.length !== 1) unsupported(source);
            configured.add(id);
          }
          warn('Synchronized clip flattened to cuts. Check sync and links.',
            'Synchronisierter Clip in Schnitte aufgelöst. Synchronität und Verknüpfungen prüfen.');
        } else if (mc) warn('The timeline shows only the selected multicam angles.',
          'Die Zeitleiste zeigt nur die gewählten Multicam-Winkel.');
        else warn('Container flattened to individual cuts. Check roles, links and compositing.',
          'Container in einzelne Schnitte aufgelöst. Rollen, Verknüpfungen und Bildkomposition prüfen.');
      }
      const start = time(el, 'start', 0);
      const length = time(el, 'duration', el.tagName === 'asset-clip' && asset?.hasAttribute('duration')
        ? time(asset, 'duration') : undefined);
      const end = record + length;
      if (length <= 0) invalid();
      if (!scope.trim) {
        if (record < -epsilon || end > maxSeconds + epsilon) invalid();
        result.duration = Math.max(result.duration, end);
      }
      const enabled = flag(el, 'enabled', true) && scope.enabled;
      const trim = {
        from: Math.max(scope.trim?.from ?? 0, record), to: Math.min(scope.trim?.to ?? maxSeconds, end),
      };
      const inside: Scope = {...scope, enabled, trim};
      let container: CutContainer | undefined;
      const kind = el.tagName;
      if (trim.to > trim.from + epsilon && (kind === 'mc-clip' || kind === 'ref-clip' || kind === 'sync-clip')) {
        const id = attr(el, 'ref');
        container = {
          id: items, parent: scope.parent, kind, name: name || attr(resources.get(id), 'name') || id,
          ref: id || undefined, startTime: trim.from, duration: trim.to - trim.from,
          sourceStart: start + (trim.from - record),
        };
        (result.containers ??= []).push(container);
        inside.parent = items;
      }
      const level = one(el, 'adjust-volume');
      if (level && (wrapper || ref || mc)) {
        const volume = readFcpxVolume(level, length, charge, levelWarning, fail);
        inside.gain *= volume?.gain ?? 1;
        if (volume?.fadeInDuration || volume?.fadeOutDuration) levelWarning(
          'Container fades are omitted when flattening the edit.',
          'Container-Blenden entfallen beim Auflösen des Schnitts.');
      }
      let includeMarkers = true;
      if (ref) compound(el, record - start, start, length, lane, inside, depth);
      if (mc) {
        includeMarkers = multicam(el, record - start, start, length, lane, inside, depth, container);
        // An enclosing component mask may remove the entire angle selection.
        // External anchors below still inherit the enclosing scope.
        if (!includeMarkers && container) result.containers!.pop();
      }
      if (asset) {
        if (el.hasAttribute('format')) resource(attr(el, 'format'), 'format');
        if ((positive(el, 'srcID') ?? 1) !== 1) invalid();
        const select = el.tagName === 'asset-clip' ? (attr(el, 'srcEnable') || 'all') : el.tagName;
        if (!['audio', 'video', 'all'].includes(select)) invalid();
        const audio = select !== 'video' && flag(asset, 'hasAudio', select === 'audio' ||
          asset.hasAttribute('audioChannels') || asset.hasAttribute('audioSources'));
        const video = select !== 'audio' && flag(asset, 'hasVideo', select === 'video' || asset.hasAttribute('videoSources'));
        if (!audio && !video) fail('Missing media components.', 'Fehlende Medienkomponenten.');
        const emitted: CutItem[] = [];
        const component = one(el, 'audio-channel-source');
        if ((el.hasAttribute('audioStart') || el.hasAttribute('audioDuration')) && !(audio && video)) invalid();
        if (component && !audio) channels();
        if (component) charge(component);
        for (const kind of ['Video', 'Audio'] as const) {
          const isAudio = kind === 'Audio';
          if (isAudio ? !audio || !scope.audio : !video || !scope.video) continue;
          const local = isAudio ? time(el, 'audioStart', start) : start;
          const duration = isAudio ? time(el, 'audioDuration', length) : length;
          if (duration <= 0) invalid();
          const at = record + (local - start);
          const left = scope.trim ? Math.max(0, scope.trim.from - at) : 0;
          const right = scope.trim ? Math.max(0, at + duration - scope.trim.to) : 0;
          if (scope.trim && duration - left - right <= epsilon) continue;
          const media = source(asset, kind, el);
          let role = attr(el, isAudio ? 'audioRole' : 'videoRole') || attr(el, 'role');
          let active = enabled;
          const cut: CutItem = {
            ...(scope.parent !== undefined && {containerId: scope.parent}),
            name: name || media.name, mediaKey: media.key,
            startTime: at + left, sourceOffset: local - media.sourceStart! + left, duration: duration - left - right,
          };
          if (isAudio) {
            // Subtracting a long timecode can leave an aligned sample
            // fractionally early, incorrectly selecting the resampler.
            if (media.sampleRate) {
              const aligned = Math.round(cut.sourceOffset * media.sampleRate) / media.sampleRate;
              if (Math.abs(aligned - cut.sourceOffset) <= epsilon) cut.sourceOffset = aligned;
            }
            const config = component ?? el;
            if (config.hasAttribute('outCh') || (component && (
                children(component).some(c => !['adjust-volume', 'mute'].includes(c.tagName)) ||
                component.hasAttribute('start') || component.hasAttribute('duration')))) channels();
            if (component || config.hasAttribute('srcCh')) {
              const all = media.channels === 1 ? '1' : media.channels === 2 ? '1,2' : '';
              if (!all || attr(config, 'srcCh') !== all) channels();
            }
            let adjustment = level, muted = false;
            if (component) {
              active = active && flag(component, 'enabled', true) && flag(component, 'active', true);
              role = attr(component, 'role') || role;
              const inner = one(component, 'adjust-volume');
              if (level && inner) fail('Stacked clip and component gain requires a render.',
                'Gleichzeitiger Clip- und Komponentenpegel erfordert eine gerenderte Datei.');
              adjustment = inner ?? level;
              const mute = one(component, 'mute');
              if (mute) {
                if (mute.firstElementChild || Math.abs(time(mute, 'start') - local) > epsilon ||
                    Math.abs(time(mute, 'duration') - duration) > epsilon) {
                  fail('Only a complete audio clip can be muted.', 'Nur vollständige Audioclips können stummgeschaltet werden.');
                }
                muted = true;
              }
            }
            const volume = adjustment && readFcpxVolume(adjustment, duration, charge, levelWarning, fail, local);
            if (volume?.keys) {
              keyframed = true;
              canReturn = false;
            }
            trimFcpxVolume(cut, volume, left, right, scope.gain, muted, levelWarning, fail);
          }
          add(kind, lane, role, active, media, cut);
          emitted.push(cut);
        }
        includeMarkers = emitted.length > 0;
        if (emitted.length === 2) for (const cut of emitted) cut.linkGroup = 'av-' + items;
      }
      let primary = false;
      for (const child of children(el)) {
        const tag = child.tagName;
        if (mediaTags.includes(tag) || ['clip', 'ref-clip', 'sync-clip', 'mc-clip', 'spine', 'gap'].includes(tag)) {
          const position = laneOf(child);
          const at = record + (time(child, 'offset', 0) - start);
          // A generic clip contains one primary story element. Connected
          // elements, including secondary spines, are timed independently.
          if (position === 0) {
            if (!wrapper || primary) unsupported(child);
            primary = true;
          } else if (tag === 'gap' || lane.at(-1) !== 0) unsupported(child);
          const path = position ? [...lane.slice(0, -1), position] : [...lane, 0];
          const inherited = position ? scope : inside;
          let childEnd: number;
          if (tag === 'spine') {
            if (position) warn('Secondary storyline flattened.', 'Sekundäre Handlung in einzelne Schnitte aufgelöst.');
            childEnd = serial(child, at, position ? [...path, 0] : path, inherited, depth + 1);
          } else childEnd = story(child, at, path, inherited, depth + 1, position ? undefined : name);
          context = here;
          if (sync && !position) {
            const first = tag === 'spine' ? at + time(child.firstElementChild!, 'offset', 0) : at;
            if (first > record + epsilon || childEnd < end - epsilon) {
              fail('Synchronized trim exceeds its primary storyline.',
                'Ausschnitt des synchronisierten Clips überschreitet die primäre Handlung.');
            }
          }
        } else if (tag === 'caption') {
          charge(child);
          canReturn = false;
          // A connected caption starts on its anchor's local clock but
          // can continue across later cuts. Never duplicate it via angles.
          if (depth !== 0 || !laneOf(child)) unsupported(child);
          if (!flag(child, 'enabled', true)) {
            warn('Disabled captions are omitted.', 'Deaktivierte Untertitel entfallen.');
            continue;
          }
          const role = attr(child, 'role');
          if (child.hasAttribute('role') && !role) invalid();
          const text = captionText(child);
          if (text === undefined) fail('Use one plain text block per caption.',
            'Je Untertitel einen einfachen Textblock verwenden.');
          const from = time(child, 'offset', 0) - start;
          const span = time(child, 'duration');
          if (child.hasAttribute('start')) time(child, 'start');
          if (from < -epsilon || from >= length - epsilon || span <= 0) invalid();
          if (++captionCount > 10000) limit();
          let cues = byRole.get(role);
          if (!cues) {
            if (byRole.size >= 128) limit();
            byRole.set(role, cues = []);
          }
          const at = record + from;
          cues.push({start: captionFrame(at, frameRate), end: captionFrame(at + span, frameRate), text});
        } else if (tag === 'marker' || tag === 'chapter-marker') {
          if (includeMarkers) marker(child, record, start, length, mc || sync ? inside : scope);
        } else if (tag === 'audio-channel-source' && asset) continue;
        else if ((tag === 'mc-source' && mc) || (tag === 'sync-source' && sync)) continue;
        else if (tag === 'adjust-volume' && (asset || wrapper || ref || mc)) continue;
        else if (tag.startsWith('adjust-') || tag.startsWith('filter-') || tag === 'param' ||
            (tag === 'conform-rate' && !flag(child, 'scaleEnabled', true))) {
          warn('Filters and adjustments are omitted.', 'Filter und Anpassungen entfallen.');
        } else if (['note', 'metadata', 'keyword', 'rating', 'analysis-marker'].includes(tag)) {
          warn('Additional clip annotations are omitted.', 'Zusätzliche Clip-Anmerkungen entfallen.');
        } else unsupported(child);
      }
      if (wrapper && !primary) unsupported(el);
      return end;
    }
    function finishTracks() {
      const sorted = [...lanes.values()].sort((a, b) => a.track.kind === b.track.kind
        ? a.track.kind === 'Video' ? order(a.lane, b.lane) : order(b.lane, a.lane)
        : a.track.kind === 'Video' ? -1 : 1);
      for (const {track} of sorted) {
        track.clips.sort((a, b) => a.startTime - b.startTime);
        for (let i = 1; i < track.clips.length; i++) {
          const prev = track.clips[i - 1];
          if (prev.startTime + prev.duration > track.clips[i].startTime + epsilon) {
            fail('Overlapping edits in the same lane and role.', 'Überlappende Schnitte in derselben Spur und Rolle.');
          }
        }
        result.tracks.push(track);
      }
      if (result.tracks.filter(t => t.kind === 'Video').length > 32) limit();
    }
    if (checkAngles) {
      // The normal import selects only the visible components. Validate each
      // retained angle independently on its full multicam clock before
      // offering a switchable return. Keep aggregate traversal budgets.
      for (const angle of checkAngles) {
        const mc = angle.parentElement!;
        const origin = time(mc, 'tcStart', 0);
        const extent = mc.hasAttribute('duration') ? time(mc, 'duration') : undefined;
        const before = cuts;
        result.duration = 0;
        result.tracks = [];
        lanes.clear();
        serial(angle, -origin, [0], {enabled: true, audio: true, video: true, gain: 1}, 0, origin, extent);
        if (!canReturn || cuts === before || (extent !== undefined && result.duration > extent + epsilon)) invalid();
        finishTracks();
      }
      return result;
    }
    serial(spine, -globalStart, [0], {enabled: true, audio: true, video: true, gain: 1}, 0, globalStart);
    context = prefix;
    if (!cuts) fail('No audio or video clips found.', 'Keine Audio- oder Videoclips gefunden.');
    if (seq.hasAttribute('duration')) {
      const length = time(seq, 'duration');
      if (length < result.duration - epsilon) fail('Clip exceeds the sequence duration.', 'Clip überschreitet die Sequenzdauer.');
      result.duration = length;
    }
    finishTracks();
    if (byRole.size) {
      // Languages may run concurrently. Check the full set, including roles
      // not ultimately chosen, without merging overlapping translations.
      const alternatives = Array.from(byRole, ([role, cues]) => {
        cues.sort((a, b) => a.start - b.start);
        if (!validCaptions({...result, captions: cues, captionRole: role || undefined})) fail(
          'Check caption roles and use non-overlapping, frame-aligned ranges per role within the picture sequence.',
          'Untertitelrollen prüfen und je Rolle überlappungsfreie, bildgenaue Bereiche innerhalb der Bildsequenz verwenden.');
        return {role, cues};
      });
      if (alternatives.length === 1) {
        result.captions = alternatives[0].cues;
        if (alternatives[0].role) result.captionRole = alternatives[0].role;
      } else result.captionTracks = alternatives;
      warn('Caption text, timing and the selected role transfer. Styling, placement and notes are omitted.',
        'Untertiteltext, Zeitangaben und die gewählte Rolle werden übernommen. Gestaltung, Position und Notizen entfallen.');
    }
    if (result.containers?.length && canReturn) {
      // Dormant angles may contain unsupported items. Keep the original
      // selected-angle import available in that case, without a return graph.
      try {
        const graph = hierarchy(index);
        if (graph.angleDefinitions.length) readProject(index, graph.angleDefinitions);
        result.fcpxmlHierarchy = {template: graph.text, assets};
      } catch { /* The Delivery review offers only flat export. */ }
    }
    if (keyframed) {
      restoreXmlGain(result, warn);
      warn('Check volume interpolation in Final Cut against a reference mix.',
        'Pegelverlauf in Final Cut mit einer Referenzmischung vergleichen.');
    }
    result.warnings = [...warnings];
    return result;
  }
  return {names, read: (index: number) => readProject(index), hierarchy};
}
