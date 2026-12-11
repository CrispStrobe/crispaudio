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
  const {inspectPremiere} = await server.ssrLoadModule('/src/lib/interchange/inspectPremiere.ts');
  for (const name of [...names].sort()) {
    if (!name.endsWith('.prproj')) continue;
    const path = join(directory, name);
    assert.ok((await stat(path)).size <= 8 * 1024 * 1024, name);
    const result = await inspectPremiere(new Blob([await readFile(path)]));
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
  assert.ok(sequences > 0, 'No matching sequence dumps');
  console.log(`${checked} Premiere projects inspected, ${media} media records, ${pairs} paired dumps, ${sequences} sequences and ${paths} paths compared`);
} finally {
  dom.window.close();
  await server.close();
}
