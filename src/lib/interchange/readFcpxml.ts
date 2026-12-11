import { parseFcpxTime } from './fcpxmlTime';
import type { CutItem, CutKind, CutMedia, CutTimeline, CutTrack } from './model';
import { supportsDropFrame } from './xmemlTime';
import { children, preflight } from './xmlPreflight';

const epsilon = 1e-9;
const maxSeconds = 7 * 86400;
const mediaTags = ['asset-clip', 'audio', 'video'];
const sequenceRates = new Map([
  ['32k', 32000], ['44.1k', 44100], ['48k', 48000], ['88.2k', 88200],
  ['96k', 96000], ['176.4k', 176400], ['192k', 192000],
]);

/** Only the selected project's primary storyline is interpreted. Sequences
 * inside media resources are compound definitions, never additional projects. */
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
  function resource(id: string, type: 'format' | 'asset') {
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

  function read(index: number): CutTimeline {
    context = '';
    if (!Number.isInteger(index) || !projects[index]) invalid();
    const prefix = names[index] + ' · ';
    context = prefix;
    const warnings = new Set<string>();
    function warn(en: string, de: string) {
      if (warnings.size < 63) warnings.add(context + tr(en, de));
      else warnings.add(tr('Additional warnings omitted.', 'Weitere Hinweise ausgeblendet.'));
    }
    const seq = one(projects[index], 'sequence') ?? invalid();
    const spine = one(seq, 'spine') ?? invalid();
    const format = resource(attr(seq, 'format'), 'format');
    if (time(spine, 'offset', 0) !== 0 || (attr(spine, 'lane') || '0') !== '0' ||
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

    const lanes = new Map<string, {lane: number; track: CutTrack}>();
    let items = 0, cuts = 0;
    function add(kind: CutKind, lane: number, role: string, enabled: boolean, media: CutMedia, item: CutItem) {
      if (++cuts > 10000) limit();
      const end = item.startTime + item.duration;
      if (item.startTime < -epsilon || item.duration <= 0 || end > maxSeconds + epsilon ||
          item.sourceOffset < -epsilon || item.sourceOffset + item.duration > (media.duration ?? maxSeconds) + epsilon) {
        fail('Cut lies outside the media or timeline.', 'Schnitt liegt außerhalb des Mediums oder der Zeitleiste.');
      }
      item.sourceOffset = Math.max(0, item.sourceOffset);
      item.startTime = Math.max(0, item.startTime);
      result.duration = Math.max(result.duration, end);
      const key = JSON.stringify([kind, lane, enabled, role]);
      let bucket = lanes.get(key);
      if (!bucket) {
        if (lanes.size >= 128) limit();
        const name = role || kind[0] + (Math.abs(lane) + (kind === 'Video' || lane === 0 ? 1 : 0));
        bucket = {lane, track: {kind, name, enabled, clips: []}};
        lanes.set(key, bucket);
      }
      bucket.track.clips.push(item);
    }
    function marker(el: Element, record: number, start: number, length: number) {
      if (result.markers.length >= 2000) limit();
      const offset = time(el, 'start') - start, duration = time(el, 'duration', 0);
      if (duration < 0 || record + offset + duration > maxSeconds) invalid();
      if (offset < -epsilon || offset >= length + epsilon) {
        warn('A marker outside the selected trim is omitted.', 'Ein Marker außerhalb des Ausschnitts entfällt.');
        return;
      }
      if (el.tagName === 'chapter-marker' || el.hasAttribute('completed') || el.hasAttribute('note')) {
        warn('Only the marker name and range are retained.', 'Nur Markername und -bereich bleiben erhalten.');
      }
      result.markers.push({name: attr(el, 'value'), start: Math.max(0, record + offset), duration});
    }
    function unsupported(el: Element): never {
      const tag = el.tagName.slice(0, 80);
      return fail('Unsupported story element or timing change (' + tag + ').',
        'Nicht unterstütztes Story-Element oder Zeitänderung (' + tag + ').');
    }
    // https://developer.apple.com/documentation/professional-video-applications/timing-attributes
    // Anchors use their parent's *local* clock, and may outlast its trim.
    function story(el: Element, record: number, lane: number): number {
      if (++items > 10000) limit();
      const label = attr(el, 'name') || tr('item ', 'Element ') + items;
      const here = prefix + label + ' · ';
      context = here;
      const isGap = el.tagName === 'gap';
      if (!isGap && !mediaTags.includes(el.tagName)) unsupported(el);
      const asset = isGap ? undefined : resource(attr(el, 'ref'), 'asset');
      const start = time(el, 'start', 0);
      const length = time(el, 'duration', el.tagName === 'asset-clip' && asset?.hasAttribute('duration')
        ? time(asset, 'duration') : undefined);
      if (length <= 0 || record < -epsilon || record + length > maxSeconds + epsilon) invalid();
      result.duration = Math.max(result.duration, record + length);
      const enabled = flag(el, 'enabled', true);
      if (asset) {
        if (el.hasAttribute('format')) resource(attr(el, 'format'), 'format');
        if ((positive(el, 'srcID') ?? 1) !== 1) invalid();
        const select = el.tagName === 'asset-clip' ? (attr(el, 'srcEnable') || 'all') : el.tagName;
        if (!['audio', 'video', 'all'].includes(select)) invalid();
        const audio = select !== 'video' && flag(asset, 'hasAudio', select === 'audio' ||
          asset.hasAttribute('audioChannels') || asset.hasAttribute('audioSources'));
        const video = select !== 'audio' && flag(asset, 'hasVideo', select === 'video' || asset.hasAttribute('videoSources'));
        if (!audio && !video) fail('Missing media components.', 'Fehlende Medienkomponenten.');
        const linkGroup = audio && video ? 'av-' + items : undefined;
        const component = one(el, 'audio-channel-source');
        if ((el.hasAttribute('audioStart') || el.hasAttribute('audioDuration')) && !linkGroup) invalid();
        if (component && !audio) channels();
        for (const kind of ['Video', 'Audio'] as const) {
          const isAudio = kind === 'Audio';
          if (isAudio ? !audio : !video) continue;
          const media = source(asset, kind, el);
          let role = attr(el, isAudio ? 'audioRole' : 'videoRole') || attr(el, 'role');
          let active = enabled;
          if (isAudio) {
            const config = component ?? el;
            if (config.hasAttribute('outCh') || (component && (component.firstElementChild ||
                component.hasAttribute('start') || component.hasAttribute('duration')))) channels();
            if (component || config.hasAttribute('srcCh')) {
              const all = media.channels === 1 ? '1' : media.channels === 2 ? '1,2' : '';
              if (!all || attr(config, 'srcCh') !== all) channels();
            }
            if (component) {
              active = active && flag(component, 'enabled', true) && flag(component, 'active', true);
              role = attr(component, 'role') || role;
            }
          }
          const local = isAudio ? time(el, 'audioStart', start) : start;
          const duration = isAudio ? time(el, 'audioDuration', length) : length;
          add(kind, lane, role, active, media, {
            name: attr(el, 'name') || media.name, mediaKey: media.key, linkGroup,
            startTime: record + (local - start), sourceOffset: local - media.sourceStart!, duration,
          });
        }
      }
      for (const child of children(el)) {
        const tag = child.tagName;
        if (mediaTags.includes(tag)) {
          const raw = attr(child, 'lane');
          if (lane !== 0 || !/^-?\d+$/.test(raw) || !+raw || !Number.isSafeInteger(+raw)) unsupported(child);
          story(child, record + (time(child, 'offset', 0) - start), +raw);
          context = here;
        } else if (tag === 'marker' || tag === 'chapter-marker') marker(child, record, start, length);
        else if (tag === 'audio-channel-source' && asset) continue;
        else if (tag.startsWith('adjust-') || tag.startsWith('filter-') || tag === 'param' ||
            (tag === 'conform-rate' && !flag(child, 'scaleEnabled', true))) {
          warn('Filters and adjustments are omitted.', 'Filter und Anpassungen entfallen.');
        } else if (['note', 'metadata', 'keyword', 'rating', 'analysis-marker'].includes(tag)) {
          warn('Additional clip annotations are omitted.', 'Zusätzliche Clip-Anmerkungen entfallen.');
        } else unsupported(child);
      }
      return record + length;
    }
    let cursor = 0;
    for (const element of children(spine)) {
      context = prefix;
      if ((attr(element, 'lane') || '0') !== '0') invalid();
      const record = time(element, 'offset', 0) - globalStart;
      if (record < cursor - epsilon) fail('Overlapping primary storyline.', 'Überlappung in der primären Handlung.');
      cursor = story(element, record, 0);
    }
    context = prefix;
    if (!cuts) fail('No audio or video clips found.', 'Keine Audio- oder Videoclips gefunden.');
    if (seq.hasAttribute('duration')) {
      const length = time(seq, 'duration');
      if (length < result.duration - epsilon) fail('Clip exceeds the sequence duration.', 'Clip überschreitet die Sequenzdauer.');
      result.duration = length;
    }
    const sorted = [...lanes.values()].sort((a, b) => a.track.kind === b.track.kind
      ? a.track.kind === 'Video' ? a.lane - b.lane : b.lane - a.lane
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
    result.warnings = [...warnings];
    return result;
  }
  return {names, read};
}
