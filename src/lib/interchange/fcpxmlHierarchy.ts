import {children, preflight} from './xmlPreflight';
import {parseFcpxTime} from './fcpxmlTime';

// A return document is a restricted FCPXML project, never the incoming library.
// Keep rational times as written. The only media URLs in the saved template
// are offline placeholders. Active paths come from the project at export.
const clock = 'format duration tcStart tcFormat';
const clip = 'name lane offset start duration enabled';
const wrapper = clip + ' format tcStart tcFormat';
const attrs = new Map(Object.entries({
  format: 'id name frameDuration width height fieldOrder paspH paspV colorSpace',
  asset: 'id name start duration format hasAudio hasVideo audioSources videoSources audioChannels audioRate',
  media: 'id name',
  sequence: clock + ' audioLayout audioRate',
  multicam: clock,
  'mc-angle': 'angleID name',
  'mc-source': 'angleID srcEnable',
  'sync-source': 'sourceID',
  spine: 'lane offset name format',
  'sync-clip': wrapper,
  clip: wrapper,
  'ref-clip': clip + ' ref srcEnable',
  'mc-clip': clip + ' ref srcEnable',
  'asset-clip': wrapper + ' ref audioStart audioDuration srcEnable audioRole videoRole',
  audio: clip + ' ref srcID srcCh role',
  video: clip + ' ref srcID role',
  gap: 'name offset start duration enabled',
  marker: 'start duration value',
  'chapter-marker': 'start duration value',
  'adjust-volume': 'amount',
  param: 'name key value enabled',
  fadeIn: 'type duration',
  fadeOut: 'type duration',
  'audio-channel-source': 'srcCh role enabled active',
  mute: 'start duration',
}).map(([tag, fields]) => [tag, fields.split(' ')]));
const omitted = new Set(['note', 'metadata', 'keyword', 'analysis-marker', 'rating']);
const omittedAttrs = new Set(['uid', 'modDate', 'note', 'completed', 'posterOffset', 'keywords', 'renderFormat']);
const times = new Set(['frameDuration', 'offset', 'start', 'duration', 'audioStart', 'audioDuration', 'tcStart']);
const story = ['clip', 'sync-clip', 'mc-clip', 'ref-clip', 'asset-clip', 'audio', 'video', 'gap'];
const referenced = new Set(['mc-clip', 'ref-clip', 'asset-clip', 'video', 'audio']);
const reel = 'com.apple.proapps.studio.reel';

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Unsupported FCPXML hierarchy');
}

function escape(value: string) {
  check(!/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(value));
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll('\r', '&#13;').replaceAll('\n', '&#10;').replaceAll('\t', '&#9;');
}

function offline(asset: Element, id: string) {
  const originals = children(asset, 'media-rep').filter(el => (el.getAttribute('kind') ?? 'original-media') === 'original-media');
  check(originals.length <= 1);
  const src = originals[0]?.getAttribute('src') ?? '';
  let name = '';
  if (/^file:\/\/(localhost)?\/[^/?#\\][^?#\\]*$/i.test(src)) {
    try { name = decodeURIComponent(src.split('/').at(-1)!); } catch { /* use resource ID */ }
  }
  if (!name || name.length > 255 || /[/\\\p{Cc}]/u.test(name) || name === '.' || name === '..') name = id;
  return 'file:///__CrispAudio_Offline__/' + id + '/' + encodeURIComponent(name);
}

// Restrict the element grammar even in unused angle definitions. In particular,
// an asset, resource, import option or second project may not hide in a clip.
function checkChildren(tag: string, nodes: Element[]) {
  const tags = nodes.map(n => n.tagName);
  switch (tag) {
    case 'sequence': return check(tags.length === 1 && tags[0] === 'spine');
    case 'media': return check(tags.length === 1 && ['multicam', 'sequence'].includes(tags[0]));
    case 'multicam': {
      const ids = nodes.map(n => n.getAttribute('angleID'));
      return check(tags.length && tags.every(t => t === 'mc-angle') && new Set(ids).size === ids.length &&
        ids.every(id => id?.trim()));
    }
    case 'spine': case 'mc-angle': return check(tags.length && tags.every(t => story.includes(t)));
    case 'adjust-volume': return check(!tags.length || (tags.length === 1 && tags[0] === 'param'));
    case 'param': return check(['', 'fadeIn', 'fadeOut', 'fadeIn,fadeOut'].includes(tags.join()));
    case 'audio-channel-source': return check(['', 'adjust-volume', 'mute', 'adjust-volume,mute'].includes(tags.join()));
  }
  if (!story.includes(tag)) return check(!tags.length);
  let phase = 0;
  function advance(next: number) {
    check(phase <= next);
    phase = next;
  }
  for (const t of tags) {
    if (t === 'adjust-volume') {
      check(!phase && tag !== 'gap' && tag !== 'video');
      advance(1);
    } else if (t === 'mc-source') {
      check(tag === 'mc-clip');
      advance(2);
    } else if (story.includes(t) || t === 'spine') {
      check(t !== 'gap' || tag === 'clip' || tag === 'sync-clip');
      advance(3);
    } else if (t === 'marker' || t === 'chapter-marker') {
      advance(4);
    } else {
      check((t === 'sync-source' && tag === 'sync-clip') ||
        (t === 'audio-channel-source' && tag === 'asset-clip'));
      advance(5);
    }
  }
}

function checkSelection(nodes: Element[], ids: Set<string>) {
  let video = false, audio = false;
  const seen = new Set<string>();
  for (const source of nodes) {
    if (source.tagName !== 'mc-source') continue;
    const id = source.getAttribute('angleID') ?? '';
    check(!seen.has(id) && ids.has(id));
    seen.add(id);
    const mode = source.getAttribute('srcEnable') ?? 'all';
    if (mode === 'all' || mode === 'video') {
      check(!video);
      video = true;
    }
    if (mode === 'all' || mode === 'audio') {
      check(!audio);
      audio = true;
    }
  }
  check(audio || video);
}

/** Called on preflighted DOM elements only. Walk references on demand. A
 * repeated compound gets one definition even when reached from two angles. */
export function buildFcpxHierarchy(version: string, sequence: Element, resources: Map<string, Element>,
                                   name = '', paths = new Map<string, string>()) {
  const active = new Set<string>();
  const definitions = new Map<string, string>();
  const missing: string[] = [];
  const angleDefinitions: Element[] = [];
  const requiredDuration = new Map<string, number>();
  const angleIDs = new Map<string, Set<string>>();
  const costs = new Map<string, number>();
  const frame = resources.get(sequence.getAttribute('format') ?? '')?.getAttribute('frameDuration');
  check(frame);
  const grid = parseFcpxTime(frame);
  let assets = 0, visits = 0;
  function resource(id: string, tag: string, depth: number, kind?: string) {
    const el = resources.get(id);
    check(el && el.tagName === tag && /^[A-Za-z_][A-Za-z0-9_.-]{0,254}$/.test(id));
    if (kind) check(el.firstElementChild?.tagName === kind);
    check(!active.has(id) && depth <= 16);
    // Charge repeated references for the whole subgraph, even if the
    // selected cut currently masks an expensive dormant branch.
    const cost = costs.get(id);
    if (cost !== undefined) {
      visits += cost;
      check(visits <= 200000);
      return;
    }
    const before = visits;
    active.add(id);
    definitions.set(id, render(el, depth));
    active.delete(id);
    costs.set(id, visits - before);
  }
  function render(el: Element, depth: number): string {
    const tag = el.tagName;
    const allowed = attrs.get(tag);
    check(allowed && ++visits <= 200000);
    const get = (key: string) => el.getAttribute(key) ?? '';
    const has = (key: string) => el.hasAttribute(key);
    check(el.getAttributeNames().every(k => allowed.includes(k) || omittedAttrs.has(k)));
    let start = '<' + tag;
    for (const key of allowed) {
      if (!has(key)) continue;
      const value = get(key);
      check(value.length <= 512);
      if (times.has(key)) {
        const time = parseFcpxTime(value);
        check(Math.abs(time) <= 604800 && (key !== 'frameDuration' || time > 0));
        if (key === 'duration' || key === 'audioDuration') {
          check(time > 0 || (time === 0 && ['marker', 'chapter-marker', 'fadeIn', 'fadeOut'].includes(tag)));
        }
      }
      if (['enabled', 'active', 'hasVideo', 'hasAudio'].includes(key)) check(['0', '1'].includes(value));
      if (key === 'audioLayout') check(value === 'mono' || value === 'stereo');
      if (key === 'audioRate' && tag === 'sequence') check(['32k','44.1k','48k','88.2k','96k','176.4k','192k'].includes(value));
      if (key === 'srcEnable') check(['video', 'audio', 'all'].includes(value) || (tag === 'mc-source' && value === 'none'));
      if (key === 'tcFormat') check(value === 'DF' || value === 'NDF');
      start += ' ' + key + '="' + escape(value) + '"';
    }
    if (has('format') || tag === 'sequence' || tag === 'multicam') resource(get('format'), 'format', depth + 1);
    if (has('format') && ['sequence', 'multicam', 'spine', 'clip', 'sync-clip'].includes(tag)) {
      check(parseFcpxTime(resources.get(get('format'))!.getAttribute('frameDuration') ?? '') === grid);
    }
    if (referenced.has(tag)) {
      const kind = tag === 'mc-clip' ? 'multicam' : tag === 'ref-clip' ? 'sequence' : undefined;
      resource(get('ref'), kind ? 'media' : 'asset', depth + 1, kind);
      if (!kind) {
        const asset = resources.get(get('ref'))!;
        const duration = get('duration') || asset.getAttribute('duration');
        check(duration);
        const origin = parseFcpxTime(asset.getAttribute('start') || '0s');
        const declared = asset.getAttribute('duration');
        const extent = declared ? parseFcpxTime(declared) : undefined;
        // The flat edit may only use the middle of a source window. A
        // relink must cover all handles, split sound and dormant angles.
        const id = get('ref');
        function requireRange(start: string, length: string) {
          const offset = parseFcpxTime(start) - origin;
          const end = offset + parseFcpxTime(length);
          check(offset >= -1e-9 && end <= (extent ?? 604800) + 1e-9);
          requiredDuration.set(id, Math.max(requiredDuration.get(id) ?? 0, extent ?? end));
        }
        requireRange(get('start') || '0s', duration);
        if (has('audioStart') || has('audioDuration')) {
          requireRange(get('audioStart') || get('start') || '0s', get('audioDuration') || duration);
        }
      }
    }
    if (tag === 'asset') {
      check(++assets <= 512 && children(el).every(c => ['media-rep', 'metadata'].includes(c.tagName)));
      const id = get('id');
      const path = paths.get(id);
      if (!path) missing.push(id);
      const src = path ?? offline(el, id);
      check(src.length <= 8192);
      const metadata = children(el, 'metadata').flatMap(m => children(m, 'md'))
        .filter(m => m.getAttribute('key') === reel);
      const value = metadata[0]?.getAttribute('value') ?? '';
      check(metadata.length <= 1 && value.length <= 512);
      const label = value ? '<metadata><md key="' + reel + '" value="' + escape(value) + '"/></metadata>' : '';
      return start + '><media-rep kind="original-media" src="' + escape(src) + '"/>' + label + '</asset>';
    }
    if (tag === 'mc-angle') angleDefinitions.push(el);
    if (tag === 'mc-source') check(get('angleID').trim());
    if (tag === 'sync-source') check(['storyline', 'connected'].includes(get('sourceID')));
    if (tag === 'marker' || tag === 'chapter-marker') check(has('start') && has('value'));
    if (story.includes(tag) && tag !== 'asset-clip') check(has('duration'));
    if (tag === 'fadeIn' || tag === 'fadeOut') check(get('type') === 'linear' && has('duration'));
    if (tag === 'param') check(get('name') && (get('key') || get('name')) === 'amount');
    if (tag === 'audio-channel-source') check(has('srcCh'));
    if (tag === 'mute') check(has('start') && has('duration'));
    const nodes = children(el).filter(c => !omitted.has(c.tagName));
    checkChildren(tag, nodes);
    if (tag === 'multicam') {
      angleIDs.set(el.parentElement!.getAttribute('id')!, new Set(nodes.map(n => n.getAttribute('angleID')!)));
    }
    if (tag === 'mc-clip') checkSelection(nodes, angleIDs.get(get('ref'))!);
    return !nodes.length ? start + '/>' :
      start + '>' + nodes.map(n => render(n, depth)).join('') + '</' + tag + '>';
  }
  check(['1.9', '1.10', '1.11'].includes(version) && name.length <= 512);
  const body = render(sequence, 0);
  const text = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n<fcpxml version="' + version +
    '"><resources>\n' + [...definitions.values()].join('\n') + '\n</resources>\n<project name="' +
    escape(name) + '">' + body + '</project>\n</fcpxml>\n';
  // Newly generated offline media-rep nodes count towards the same
  // element, attribute and byte limits as any future Open command.
  function invalid(): never { throw new Error('Invalid Final Cut hierarchy'); }
  preflight(text, 'fcpxml', invalid, invalid);
  return {text, version, angles: angleDefinitions.length, missing, angleDefinitions, requiredDuration};
}
