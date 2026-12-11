import type {CutItem, CutKind, CutMedia, CutTimeline, CutTrack} from './model';
import {premiereSeconds as seconds} from './premiereTime';

/** Keep exact clock positions until every enclosing source trim has been applied. */
export interface PremiereSpan {
  start: bigint;
  end: bigint;
  input: bigint;
  still: boolean;
  reference: CutMedia;
  child?: string;
  paired?: boolean;
}
export interface ParsedSequence {
  edit: CutTimeline;
  extent: bigint;
  spans: Map<CutItem, PremiereSpan>;
}

interface Placement {
  kind?: CutKind;
  enabled: boolean;
  from: bigint;
  to: bigint;
  at: bigint;
  instance: number;
  depth: number;
}

/** Expand only the kind requested by each parent clip. A child's zero
 * point is a display clock, never an extra offset into its track items. */
export function expandPremiere(
  root: ParsedSequence, load: (key: string) => ParsedSequence,
  tr: (en: string, de: string) => string, limit: () => never,
): CutTimeline {
  const cache = new Map<string, ParsedSequence>();
  const tracks: CutTrack[] = [];
  const sources = new Map<string, CutMedia>();
  const warnings = new Set(root.edit.warnings);
  const pairs = new Map<string, number>();
  const links = new Map<string, number>();
  let visits = 50000, instances = 0, cuts = 0, video = 0;

  function source(reference: CutMedia) {
    const previous = sources.get(reference.key);
    if (!previous) {
      if (sources.size >= 512) limit();
      sources.set(reference.key, {...reference});
      return;
    }
    if (previous.channels !== reference.channels || previous.duration !== reference.duration) {
      throw new Error(tr('Conflicting nested media properties.', 'Widersprüchliche Medienangaben in Untersequenzen.'));
    }
    // A proxy wrapper in any placed sequence must prevent an automatic match.
    if (previous.url !== reference.url) delete previous.url;
  }

  function childSequence(key: string, parent: ParsedSequence, kind: CutKind, end: bigint) {
    let child = cache.get(key);
    if (!child) {
      child = load(key);
      cache.set(key, child);
      for (const message of child.edit.warnings) warnings.add(message);
    }
    const {edit} = child;
    if (end > child.extent) {
      throw new Error(edit.name + ' · ' + tr('Trim exceeds the nested sequence.', 'Schnitt liegt hinter dem Ende der Untersequenz.'));
    }
    const matches = kind === 'Video'
      ? edit.frameRate && edit.frameRate === parent.edit.frameRate &&
        (!edit.width || !parent.edit.width || (edit.width === parent.edit.width && edit.height === parent.edit.height))
      : edit.sampleRate && edit.sampleRate === parent.edit.sampleRate;
    if (!matches || !edit.tracks.some(t => t.kind === kind)) {
      throw new Error(edit.name + ' · ' + tr(
        'Nested tracks need matching picture rates and dimensions or matching sample rates. Use separate renders.',
        'Unterspuren benötigen passende Bildraten und Bildgrößen bzw. Abtastraten. Separate Renderdateien verwenden.'));
    }
    return child;
  }

  function place(sequence: ParsedSequence, window: Placement) {
    // One parsed child can occur many times. Bound repeated visits including
    // empty lanes and trimmed-out clips independently of the XML read budget.
    for (const lane of sequence.edit.tracks) {
      if (--visits < 0) limit();
      if (window.kind && window.kind !== lane.kind) continue;
      const enabled = window.enabled && lane.enabled;
      const direct: CutItem[] = [];
      for (const item of lane.clips) {
        if (--visits < 0) limit();
        const span = sequence.spans.get(item)!;
        const start = span.start > window.from ? span.start : window.from;
        const end = span.end < window.to ? span.end : window.to;
        if (end <= start) continue;
        const at = window.at + start - window.from;
        const from = span.input + start - span.start;
        if (span.child) {
          if (window.depth >= 8) limit();
          const child = childSequence(span.child, sequence, lane.kind, span.input + span.end - span.start);
          // Only an explicit two-member A/V link to the same child can
          // carry its internal links across separately trimmed A/V uses.
          const key = span.paired ? window.instance + '/' + item.linkGroup : undefined;
          const instance = (key && pairs.get(key)) || ++instances;
          if (key) pairs.set(key, instance);
          place(child, {kind: lane.kind, enabled, from, to: from + end - start, at, instance, depth: window.depth + 1});
          continue;
        }
        if (++cuts > 10000) limit();
        source(span.reference);
        const cut = {...item, startTime: seconds(at), duration: seconds(end - start),
          sourceOffset: span.still ? 0 : seconds(from)};
        if (cut.startTime + cut.duration <= cut.startTime || cut.sourceOffset + cut.duration <= cut.sourceOffset) {
          throw new Error(tr('Nested cut is too short to represent.', 'Verschachtelter Schnitt ist zu kurz für die Darstellung.'));
        }
        if (cut.linkGroup) {
          if (window.depth) cut.linkGroup = 'nest/' + window.instance + '/' + cut.linkGroup;
          links.set(cut.linkGroup, (links.get(cut.linkGroup) ?? 0) + 1);
        }
        direct.push(cut);
      }
      // Child rows are contiguous within their parent's stacking position.
      // A direct item and a nested item in this lane never overlap in time.
      if (direct.length || (!window.depth && !lane.clips.length)) {
        if (tracks.length >= 128 || (lane.kind === 'Video' && ++video > 32)) limit();
        const name = window.depth ? sequence.edit.name + ' · ' + lane.name : lane.name;
        tracks.push({kind: lane.kind, name, enabled, clips: direct});
      }
    }
  }

  place(root, {enabled: true, from: 0n, to: root.extent, at: 0n, instance: 0, depth: 0});
  if (!cuts) throw new Error(tr('The selected nested ranges contain no clips.', 'Die gewählten Untersequenzbereiche enthalten keine Clips.'));
  for (const track of tracks) {
    for (const cut of track.clips) {
      if (cut.linkGroup && links.get(cut.linkGroup) === 1) delete cut.linkGroup;
    }
  }
  warnings.add(tr(
    'Nested cuts expanded. Only the main sequence keeps markers. Check levels and picture stacking against a render. Container links and isolated link members are omitted.',
    'Verschachtelte Schnitte aufgelöst. Nur Marker der Hauptsequenz bleiben erhalten. Pegel und Bildebenen mit einem Render vergleichen. Verknüpfungen von Containern und einzelne Gruppenmitglieder entfallen.'));
  return {...root.edit, tracks: video && ![...sources.values()].some(m => m.kind === 'Video')
    ? tracks.filter(t => t.kind !== 'Video') : tracks, media: [...sources.values()], warnings: [...warnings]};
}
