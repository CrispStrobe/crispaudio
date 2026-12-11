/**
 * Optional comparison with local .prproj files and matching ExtendScript
 * dumps from Pouf/py-premiere samples/models/minimal. No media reads.
 * node scripts/verify-premiere.mjs /path/to/minimal
 */
import assert from 'node:assert/strict';
import {readdir, readFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';

// ExtendScript exposes the cut list but omits several reasons a sequence
// cannot be reconstructed. Declare those per selection in the pinned
// corpus. An unexpected failure or a permissive import both fail the run.
function expectedRefusal(name, sequence) {
  const sample = name.split('_')[0];
  if (sequence === 'Seq A') {
    if (['07', '27', '30', '55', '56', '57', '58', '59', '60'].includes(sample)) return /transition/i;
    if (sample === '12') return /disabled/i;
  } else if (sequence === 'Seq B') {
    if (['31', '39'].includes(sample)) return /transition/i;
    if (sample === '25' || sample === '37') return /speed|retim/i;
    if (sample === '43') return /negative|range|tim/i;
  }
}

const totals = {reviewed: 0, refused: 0, clips: 0, markers: 0, stills: 0, nested: 0, files: 0};
const hz = 254016000000;

function compareEdit(name, seq, edit) {
  const label = name + ' · ' + seq.name;
  const near = (actual, ticks, field) => assert.ok(Math.abs(actual - Number(ticks) / hz) < 1e-9,
    `${label} · ${field} expected ${ticks} ticks, got ${actual} s`);
  assert.equal(edit.name, seq.name, label);
  assert.ok(Math.abs(edit.frameRate - hz / Number(seq.timebase)) < 1e-9, label);
  assert.equal(edit.sampleRate, hz / Number(seq.settings.audioSampleRate.ticks), label);
  if (typeof seq.zeroPoint === 'string') near(edit.globalStart, seq.zeroPoint, 'zero point');
  near(edit.duration, seq.end, 'sequence duration');
  const tracks = [...seq.videoTracks, ...seq.audioTracks];
  assert.equal(edit.tracks.length, tracks.length, label);
  for (const [i, track] of tracks.entries()) {
    const actual = edit.tracks[i];
    assert.equal(actual.kind, track.mediaType, label);
    assert.equal(actual.name, track.name, label);
    if (typeof track.isMuted === 'boolean') assert.equal(actual.enabled, !track.isMuted, label);
    assert.equal(actual.clips.length, track.clips.length, label);
    for (const [j, item] of track.clips.entries()) {
      const cut = actual.clips[j];
      const context = `${track.name} #${j + 1}`;
      assert.equal(cut.name, item.name, label + ' · ' + context);
      const source = edit.media.find(m => m.key === cut.mediaKey);
      assert.equal(source?.kind, track.mediaType, label + ' · ' + context);
      near(cut.startTime, item.start.ticks, context + ' start');
      near(cut.startTime + cut.duration, item.end.ticks, context + ' end');
      near(cut.duration, item.duration.ticks, context + ' duration');
      // The still uses a synthetic infinite pad. Compare its record
      // interval and zero-based replacement, never claim the pad as a trim.
      if (item.name.endsWith('.bmp')) {
        assert.equal(cut.sourceOffset, 0, label);
        totals.stills++;
      } else {
        near(cut.sourceOffset, item.inPoint.ticks, context + ' in');
        near(cut.sourceOffset + cut.duration, item.outPoint.ticks, context + ' out');
        if (item.name === 'Seq A') {
          assert.ok(!source.url, label);
          totals.nested++;
        } else totals.files++;
      }
      totals.clips++;
    }
  }
  assert.equal(edit.markers.length, seq.markers.length, label);
  for (const [i, marker] of seq.markers.entries()) {
    const actual = edit.markers[i];
    assert.equal(actual.name, marker.name, label);
    near(actual.start, marker.start.ticks, 'marker start');
    near(actual.start + actual.duration, marker.end.ticks, 'marker end');
    totals.markers++;
  }
  totals.reviewed++;
}

// The pinned dumps expose Seq B's uses of Seq A but no flattened timeline.
// Intersect their independent editor positions in seconds, without parsing
// object references, projecting a second timecode or reading any media.
const expanded = {reviewed: 0, refused: 0, placements: 0, nested: 0, stills: 0};
function compareExpansion(name, parent, child, edit) {
  const expected = [];
  for (const lanes of ['videoTracks', 'audioTracks']) {
    for (const row of parent[lanes]) {
      for (const use of row.clips) {
        if (use.name !== child.name) {
          expected.push({name: use.name, kind: row.mediaType, enabled: !row.isMuted,
            start: use.start.seconds, end: use.end.seconds, offset: use.inPoint.seconds});
          continue;
        }
        for (const lane of child[lanes]) {
          for (const item of lane.clips) {
            const a = Math.max(item.start.seconds, use.inPoint.seconds);
            const b = Math.min(item.end.seconds, use.outPoint.seconds);
            if (b <= a) continue;
            const shift = use.start.seconds - use.inPoint.seconds;
            expected.push({name: item.name, kind: lane.mediaType, enabled: !row.isMuted && !lane.isMuted,
              start: a + shift, end: b + shift, offset: item.inPoint.seconds + a - item.start.seconds});
            expanded.nested++;
          }
        }
      }
    }
  }
  const actual = edit.tracks.flatMap(t => t.clips.map(c => ({...c, kind: t.kind, enabled: t.enabled})));
  assert.equal(actual.length, expected.length, name);
  assert.equal(edit.markers.length, parent.markers.length, name);
  assert.ok(Math.abs(edit.duration - Number(parent.end) / hz) < 1e-9, name);
  assert.ok(edit.media.every(m => !m.key.startsWith('nested:') && actual.some(c => c.mediaKey === m.key)), name);
  for (const [i, item] of expected.entries()) {
    const cut = actual[i];
    const label = name + ' · ' + item.name;
    assert.equal(cut.kind, item.kind, label);
    assert.equal(cut.enabled, item.enabled, label);
    assert.equal(cut.name, item.name, label);
    assert.ok(edit.media.some(m => m.kind === cut.kind && m.key === cut.mediaKey), label);
    assert.ok(Math.abs(cut.startTime - item.start) < 1e-9, label);
    assert.ok(Math.abs(cut.startTime + cut.duration - item.end) < 1e-9, label);
    if (item.name.endsWith('.bmp')) {
      assert.equal(cut.sourceOffset, 0, label);
      expanded.stills++;
    } else assert.ok(Math.abs(cut.sourceOffset - item.offset) < 1e-9, label);
    expanded.placements++;
  }
  expanded.reviewed++;
}

const directory = process.argv[2];
if (!directory) throw new Error('Pass a directory of .prproj files and corresponding .json dumps.');
const names = new Set((await readdir(directory, {withFileTypes: true})).filter(e => e.isFile()).map(e => e.name));
const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: {middlewareMode: true, hmr: false, watch: null},
  optimizeDeps: {noDiscovery: true},
});
const dom = new JSDOM('');
globalThis.DOMParser = dom.window.DOMParser;
let checked = 0, pairs = 0, sequences = 0, media = 0, paths = 0;
try {
  const [{inspectPremiere}, {readPremiere}] = await Promise.all([
    server.ssrLoadModule('/src/lib/interchange/inspectPremiere.ts'),
    server.ssrLoadModule('/src/lib/interchange/readPremiere.ts'),
  ]);
  for (const name of [...names].sort()) {
    if (!name.endsWith('.prproj')) continue;
    globalThis.gc?.(); // Optional --expose-gc keeps repeated jsdom parses bounded on small hosts.
    const path = join(directory, name);
    assert.ok((await stat(path)).size <= 8 * 1024 * 1024, name);
    const file = new Blob([await readFile(path)]);
    const result = await inspectPremiere(file);
    checked++;
    media += result.media.length;
    const json = name.replace(/\.prproj$/, '.json');
    if (!names.has(json)) continue;
    const dump = join(directory, json);
    assert.ok((await stat(dump)).size <= 16 * 1024 * 1024, json);
    const expected = JSON.parse(await readFile(dump, 'utf8'));
    assert.equal(result.sequences.length, expected.sequences.length, name);
    for (const seq of expected.sequences) {
      const row = result.sequences.find(s => s.key === 'uid:' + seq.sequenceID);
      assert.ok(row, name);
      assert.equal(row.name, seq.name, name);
      assert.equal(row.ticksPerFrame, seq.timebase, name);
      if (typeof seq.zeroPoint === 'string') assert.equal(row.zeroPointTicks ?? '0', seq.zeroPoint, name);
      assert.equal(row.videoTracks, seq.videoTracks.length, name);
      assert.equal(row.audioTracks, seq.audioTracks.length, name);
      const tracks = [...seq.audioTracks, ...seq.videoTracks];
      assert.equal(row.clipItems, tracks.reduce((n, track) => n + track.clips.length, 0), name);
      const refusal = expectedRefusal(name, row.name);
      if (refusal) {
        await assert.rejects(readPremiere(file, row.key), refusal, name + ' · ' + row.name);
        totals.refused++;
      } else {
        compareEdit(name, seq, await readPremiere(file, row.key));
      }
      if (row.nestedSequenceKeys.length) {
        const child = expected.sequences.find(s => s.name === 'Seq A');
        assert.ok(child && seq.name === 'Seq B', name);
        const rejected = refusal || expectedRefusal(name, child.name) || (name.startsWith('24_') && /multicam/i);
        const expandedEdit = readPremiere(file, row.key, 'en', 'expand');
        if (rejected) {
          await assert.rejects(expandedEdit, rejected, name);
          expanded.refused++;
        } else compareExpansion(name, seq, child, await expandedEdit);
      }
      sequences++;
    }
    // Dumps expose panel paths, while Premiere also stores generated items
    // and alternate paths. Compare each populated panel path one way.
    const inventory = new Set(result.media.flatMap(m => [m.filePath, m.actualMediaFilePath]));
    const items = [expected.rootItem];
    while (items.length) {
      const item = items.pop();
      for (const child of item.children ?? []) items.push(child);
      for (const value of [item.mediaPath, item.proxyPath]) {
        if (typeof value !== 'string' || !value) continue;
        assert.ok(inventory.has(value), name + ' has an unmatched media or proxy path');
        paths++;
      }
    }
    pairs++;
  }
  assert.ok(totals.reviewed > 0, 'No supported matching sequence dumps');
  assert.equal(totals.reviewed + totals.refused, sequences);
  console.log(`${totals.reviewed} reconstructed sequences, ${totals.refused} expected refusals, ${totals.markers} markers, ` +
    `${totals.clips} cuts (${totals.files} file trims, ${totals.nested} nested trims, ${totals.stills} still placements)`);
  console.log(`${expanded.reviewed} expanded sequences, ${expanded.refused} expected refusals, ` +
    `${expanded.placements} placements (${expanded.nested} from child tracks, ${expanded.stills} total held stills)`);
  console.log(`${checked} Premiere projects inspected, ${media} media records, ${pairs} paired dumps, ${sequences} sequences and ${paths} paths compared`);
} finally {
  dom.window.close();
  await server.close();
}
