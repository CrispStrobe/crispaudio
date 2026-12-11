import { children, preflight } from './xmlPreflight';

const maxBytes = 8 * 1024 * 1024;

export interface PremiereMedia {
  key: string;
  title: string;
  filePath: string;
  actualMediaFilePath: string;
  relativePaths: string[];
  proxy: boolean;
  offlineReason: string;
}

export interface PremiereSequence {
  key: string;
  name: string;
  ticksPerFrame?: string;
  zeroPointTicks?: string;
  videoTracks: number;
  audioTracks: number;
  clipItems: number;
  mediaKeys: string[];
  nestedSequenceKeys: string[];
  unresolved: number;
}

export interface PremiereReport {
  format: 'PremiereData';
  compressed: boolean;
  version: string;
  projectVersion: string;
  sequences: PremiereSequence[];
  media: PremiereMedia[];
  filters: string[];
  warnings: string[];
}

function invalid(): never { throw new Error('premiereInspector.invalid'); }
function limit(): never { throw new Error('premiereInspector.limit'); }

// Avoid feeding the whole archive to a single inflate call. A tiny compressed
// block may produce many chunks before its transform returns to the reader.
async function decode(file: Blob) {
  if (file.size > maxBytes) limit();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > maxBytes) limit();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    return {xml: decoder.decode(bytes), compressed: false};
  }
  if (typeof DecompressionStream === 'undefined') throw new Error('premiereInspector.gzip');
  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, offset + 4096));
      offset += 4096;
    },
  });
  const reader = stream.pipeThrough(new DecompressionStream('gzip')).getReader();
  let size = 0;
  const parts: string[] = [];
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) limit();
      parts.push(decoder.decode(value, {stream: true}));
    }
    parts.push(decoder.decode());
    return {xml: parts.join(''), compressed: true};
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function bounded(value: string, max = 512) {
  if (value.length > max) limit();
  return value;
}

function field(node: Element, max: number) {
  if (node.firstElementChild) invalid();
  return bounded(node.textContent?.trim() ?? '', max);
}

// The two reference spaces are distinct. Only root children define global
// objects. Nested IDs can be local to a component and must not shadow them.
function objectKey(node: Element, ref = false) {
  const uid = node.getAttribute(ref ? 'ObjectURef' : 'ObjectUID');
  const id = node.getAttribute(ref ? 'ObjectRef' : 'ObjectID');
  if (uid !== null && id !== null) invalid();
  if (uid || id) return (uid ? 'uid:' : 'id:') + bounded(uid || id!, 128);
}

function inspect(xml: string, compressed: boolean) {
  preflight(xml, 'PremiereData', invalid, limit);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root.tagName !== 'PremiereData' || doc.getElementsByTagName('parsererror').length) invalid();
  const objects = new Map<string, Element>();
  const sequences: PremiereSequence[] = [];
  const media: PremiereMedia[] = [];
  const warnings = new Set<string>();
  const filters = new Set<string>();
  let project: Element | undefined;
  for (const node of children(root)) {
    const key = objectKey(node);
    if (!key) {
      if (!objectKey(node, true) && ['Sequence', 'Media'].includes(node.tagName)) invalid();
      continue;
    }
    if (objects.has(key) || objectKey(node, true)) invalid();
    objects.set(key, node);
    if (node.tagName === 'Project') {
      if (project) invalid();
      project = node;
    }
  }
  if (!project && !objects.size) invalid();

  // Budget repeated walks too, e.g. many sequences all pointing at one group.
  let visits = 2_000_000, tracks = 0, items = 0;
  function many(node: Element | undefined, tag?: string) {
    if (!node) return [];
    visits -= 1 + node.childElementCount;
    if (visits < 0) limit();
    return children(node, tag);
  }
  function one(node: Element | undefined, ...tags: string[]): Element | undefined {
    for (const tag of tags) {
      const list = many(node, tag);
      if (list.length > 1) invalid();
      node = list[0];
    }
    return node;
  }
  function read(node: Element | undefined, tag: string, max = 512) {
    const element = one(node, tag);
    return element ? field(element, max) : '';
  }
  function resolve(node: Element | undefined) {
    const key = node && objectKey(node, true);
    return key ? objects.get(key) : undefined;
  }
  function ticks(value: string) {
    if (!value) return;
    if (!/^-?\d{1,19}$/.test(value)) invalid();
    return value;
  }

  for (const [key, node] of objects) {
    if (node.tagName === 'Media') {
      if (media.length >= 10000) limit();
      const relativePaths = [...new Set(many(node, 'RelativePath').map(path => field(path, 4096)).filter(Boolean))];
      const filePath = read(node, 'FilePath', 4096);
      const actualMediaFilePath = read(node, 'ActualMediaFilePath', 4096);
      const offlineReason = read(node, 'OfflineReason');
      const proxy = /^(true|1)$/i.test(read(node, 'IsProxy'));
      const title = read(node, 'Title');
      if (offlineReason && offlineReason !== '0') warnings.add('offline');
      if (proxy) warnings.add('proxy');
      if (!filePath && !actualMediaFilePath && !relativePaths.length) warnings.add('noPath');
      if (filePath && actualMediaFilePath && filePath !== actualMediaFilePath) warnings.add('conflict');
      for (const path of [filePath, actualMediaFilePath, ...relativePaths]) {
        if (/\.aepx?$|^dynamiclink:/i.test(path)) warnings.add('dynamicLink');
        if (/\.mogrt$/i.test(path)) warnings.add('graphics');
      }
      media.push({key, title, filePath, actualMediaFilePath, relativePaths, proxy, offlineReason});
    } else if (/FilterComponent$/.test(node.tagName)) {
      const name = read(node, 'MatchName') || read(one(node, 'Component'), 'DisplayName');
      if (name) filters.add(name);
      if (filters.size > 512) limit();
      warnings.add('effects');
      if (/lumetri/i.test(name)) warnings.add('lumetri');
      if (/ADBE Text|graphic/i.test(name)) warnings.add('graphics');
    } else if (node.tagName.endsWith('TransitionTrackItem')) warnings.add('transitions');
    else if (node.tagName.startsWith('Caption')) warnings.add('captions');
    else if (/DynamicLink/i.test(node.tagName)) warnings.add('dynamicLink');
    else if (/Graphic|TitleClip/.test(node.tagName)) warnings.add('graphics');
  }
  if (doc.getElementsByTagName('Source.Monitor.Multicam.Enabled').length) warnings.add('multicam');

  for (const [key, node] of objects) {
    if (node.tagName !== 'Sequence') continue;
    if (sequences.length >= 512) limit();
    const mediaKeys = new Set<string>(), nestedSequenceKeys = new Set<string>();
    const sequence: PremiereSequence = {
      key, name: read(node, 'Name'),
      zeroPointTicks: ticks(read(one(node, 'Node', 'Properties'), 'MZ.ZeroPoint')),
      audioTracks: 0, videoTracks: 0, clipItems: 0, unresolved: 0, mediaKeys: [], nestedSequenceKeys: [],
    };
    // Follow direct A/V clip dependencies only. Never recursively flatten
    // nested sequences or associate every media object with every sequence.
    for (const pair of many(one(node, 'TrackGroups'), 'TrackGroup')) {
      const group = resolve(one(pair, 'Second'));
      if (group?.tagName === 'DataTrackGroup') continue;
      if (!group || !['VideoTrackGroup', 'AudioTrackGroup'].includes(group.tagName)) {
        sequence.unresolved++;
        continue;
      }
      const video = group.tagName === 'VideoTrackGroup';
      const info = one(group, 'TrackGroup');
      if (!info) { sequence.unresolved++; continue; }
      if (video) sequence.ticksPerFrame = ticks(read(info, 'FrameRate'));
      for (const trackRef of many(one(info, 'Tracks'), 'Track')) {
        if (++tracks > 4096) limit();
        const track = resolve(trackRef);
        const body = one(track, 'ClipTrack');
        if (!body || track?.tagName !== (video ? 'VideoClipTrack' : 'AudioClipTrack')) {
          sequence.unresolved++;
          continue;
        }
        if (video) sequence.videoTracks++;
        else sequence.audioTracks++;
        for (const ref of many(one(body, 'ClipItems', 'TrackItems'), 'TrackItem')) {
          if (++items > 50000) limit();
          sequence.clipItems++;
          const item = resolve(ref);
          const sub = resolve(one(item, 'ClipTrackItem', 'SubClip'));
          const clip = resolve(one(sub, 'Clip'));
          const source = resolve(one(clip, 'Clip', 'Source'));
          const file = resolve(one(source, 'MediaSource', 'Media'));
          const nested = resolve(one(source, 'SequenceSource', 'Sequence'));
          if (file?.tagName === 'Media' && !nested) mediaKeys.add(objectKey(file)!);
          else if (nested?.tagName === 'Sequence' && !file) nestedSequenceKeys.add(objectKey(nested)!);
          else sequence.unresolved++;
        }
      }
    }
    if (sequence.unresolved) warnings.add('unresolved');
    if (nestedSequenceKeys.size) warnings.add('nested');
    sequence.mediaKeys = [...mediaKeys];
    sequence.nestedSequenceKeys = [...nestedSequenceKeys];
    sequences.push(sequence);
  }
  if (!project && !sequences.length && !media.length) invalid();
  const report: PremiereReport = {
    format: 'PremiereData', compressed, version: bounded(root.getAttribute('Version') ?? '', 64),
    projectVersion: bounded(project?.getAttribute('Version') ?? '', 64),
    sequences, media, filters: [...filters], warnings: [...warnings],
  };
  return {report, objects, many, one, read, resolve, objectKey, limit};
}

/** The cut reader shares the same preflight, reference index and traversal budget. */
export async function openPremiereGraph(file: Blob) {
  try {
    const {xml, compressed} = await decode(file);
    return inspect(xml, compressed);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('premiereInspector.')) throw error;
    return invalid();
  }
}

/** Only the report is serialized. It contains neither live DOM objects nor callbacks. */
export async function inspectPremiere(file: Blob): Promise<PremiereReport> {
  return (await openPremiereGraph(file)).report;
}
