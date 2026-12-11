/** Full-day CMX clock and picture mapping check. No media or editor required. */
import assert from 'node:assert/strict';
import {createServer} from 'vite';

const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'error',
  server: {middlewareMode: true, hmr: false, watch: null},
  optimizeDeps: {noDiscovery: true},
});
try {
  const [{projectCuts}, {readEdl, edlRates}, {writeEdl}] = await Promise.all(
    ['projectCuts', 'readEdl', 'writeEdl'].map(name => server.ssrLoadModule('/src/lib/interchange/' + name + '.ts')),
  );
  const pad = n => String(n).padStart(2, '0');
  let checked = 0;
  for (const fps of edlRates) {
    const modes = fps === 30000/1001 || fps === 60000/1001 ? [false, true] : [false];
    for (const drop of modes) {
      const nominal = Math.round(fps);
      const skip = drop ? nominal / 15 : 0;
      for (let minute = 0; minute < 1440; minute++) {
        // Compute the first legal address directly, independently of the formatter.
        const omitted = (minute - Math.floor(minute / 10)) * skip;
        const frame = minute % 10 ? skip : 0;
        const first = minute * 60 * nominal - omitted + frame;
        const label = [pad(Math.floor(minute / 60)), pad(minute % 60), '00'].join(':')
          + (drop ? ';' : ':') + pad(frame);
        const clip = (id, at, length, trim, fade = 0) => ({
          id, name: 'Leipzig ' + id, transition: fade ? 'fade' : 'cut',
          transitionDuration: fade/fps, fadeIn: 0, fadeOut: 0,
          startTime: at/fps, sourceOffset: trim/fps, duration: length/fps,
          sourceClock: {sourceId: 'legacy-video', reel: 'Über Original ' + id,
            sourceStart: first/fps, sourceRate: fps, sourceDropFrame: drop},
        });
        const project = {
          name: 'Scene', sequenceStartSeconds: first/fps, minimumDuration: 144/fps,
          frameRate: fps, sequenceDropFrame: drop, sampleRate: 48000, tracks: [],
          video: {path: '/Dreh/Raum 1 % #.mov', duration: 25, clips: [
            clip('a', 0, 37, 0), clip('b', 30, 82, 16, 7), clip('c', 119, 21, 15),
          ]},
        };
        const cuts = projectCuts(project, new Map(), 'en', 'edl');
        assert.equal(cuts.tracks.length, 1);
        const {document} = writeEdl(cuts, 0);
        const firstEvent = document.split('\r\n').find(line => line.startsWith('001 '));
        assert.equal(firstEvent.trim().split(/\s+/).at(-2), label);
        const back = readEdl(document, fps);
        assert.equal(back.globalStart, first/fps);
        assert.equal(back.duration, 144/fps);
        assert.equal(back.tracks[0].clips[1].dissolve.duration, 7/fps);
        assert.equal(back.tracks[0].clips[1].sourceOffset, 16/fps);
        assert.equal(writeEdl(back, 0).document, document);
        checked++;
      }
    }
  }
  assert.equal(checked, 14400);
  console.log('PASS', checked, 'CMX sequences,', checked * 3, 'picture clips');
} finally {
  await server.close();
}
