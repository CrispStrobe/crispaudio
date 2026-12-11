"""Exercise the production interchange adapters offline from Python verification scripts."""
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]

# Use the actual TypeScript readers and writers. No web server or file picker.
BRIDGE = """
import {json} from 'node:stream/consumers';
import {JSDOM} from 'jsdom';
import {createServer} from 'vite';
const inputs = await json(process.stdin);
const {window} = new JSDOM();
globalThis.DOMParser = window.DOMParser;
const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: {middlewareMode: true, hmr: false, watch: null},
  optimizeDeps: {noDiscovery: true},
});
try {
  const {dialect, batch} = inputs;
  const [{['open'+dialect]: open, ['read'+dialect]: read}, {['write'+dialect]: write}] = await Promise.all([
    server.ssrLoadModule('/src/lib/interchange/read' + dialect + '.ts'),
    ['Otio', 'Premiere'].includes(dialect) ? {} : server.ssrLoadModule('/src/lib/interchange/write' + dialect + '.ts'),
  ]);
  const results = await Promise.all(batch.map(async input => {
    if (dialect === 'Fcpxml' && input.hierarchy) {
      const [{applyCuts}, {writeFcpxmlHierarchy}] = await Promise.all([
        server.ssrLoadModule('/src/lib/interchange/applyCuts.ts'),
        server.ssrLoadModule('/src/lib/interchange/writeFcpxmlHierarchy.ts'),
      ]);
      // Synthetic media bindings exercise active A/V aliases, independent
      // source IDs, relocation and inactive angles without opening files.
      const cuts = open(input.xml).read(input.index);
      const sources = new Map(), bindings = new Map(), cameras = [];
      for (const {key, kind, name, duration, url, sampleRate, channels} of cuts.media) {
        const path = '/New Set/' + new URL(url).pathname.slice(1);
        if (kind === 'Video') {
          bindings.set(key, cameras.length ? key : 'legacy-video');
          cameras.push({path, id:key, duration, name});
        } else {
          bindings.set(key, key);
          sources.set(key, {id:key, name, duration, filePath:path, sampleRate, channels});
        }
      }
      const video = cameras.length ? {...cameras[0], sources:cameras.slice(1), clips:[]} : undefined;
      const empty = {id:'p', name:'Return & Review', tracks:[], duration:0, sampleRate:cuts.sampleRate, video};
      const applied = applyCuts(cuts, empty, sources, bindings);
      return writeFcpxmlHierarchy(JSON.parse(JSON.stringify(applied)), sources);
    }
    if (dialect === 'Premiere') return read(new Blob([input.xml]), input.key, 'en', input.nests);
    if (dialect === 'Ale') return input.log ? write(input.log) : read(input.ale);
    if (dialect === 'Edl') return input.cuts ? write(input.cuts, input.track ?? 0) : read(input.edl, input.rate);
    if (dialect === 'Otio') return read(input.otio);
    if (input.cuts) return write(input.cuts);
    const doc = open(input.xml);
    return {names: doc.names, cuts: doc.read(input.index)};
  }));
  process.stdout.write(JSON.stringify(results));
} finally {
  await server.close();
  window.close();
}
"""


def crisp(inputs, dialect='Xmeml'):
    if dialect not in ('Xmeml', 'Fcpxml', 'Edl', 'Otio', 'Ale', 'Premiere'):
        raise ValueError('Unknown interchange dialect')
    result = subprocess.run(
        ['node', '--input-type=module', '-e', BRIDGE], cwd=ROOT,
        input=json.dumps(dict(dialect=dialect, batch=inputs)), stdout=subprocess.PIPE, encoding='utf-8',
        timeout=60, check=True,
    )
    return json.loads(result.stdout)
