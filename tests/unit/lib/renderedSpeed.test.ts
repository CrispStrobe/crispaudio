import {expect, it, vi} from 'vitest';
import {RecallBuffer} from '../../fixtures/sourcePluginRecall';
import {toAaf} from '../../../src/lib/interchange/aaf';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';
import {openXmeml} from '../../../src/lib/interchange/readXmeml';
import {writeFcpxml} from '../../../src/lib/interchange/writeFcpxml';
import {writeXmeml} from '../../../src/lib/interchange/writeXmeml';
import {readOtio} from '../../../src/lib/interchange/readOtio';
import {projectCuts} from '../../../src/lib/interchange/projectCuts';
import {assembleTimedCutImport} from '../../../src/lib/interchange/stageMedia';

const hz = 48000;
const frames = 1920;
const time = (value: number) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate: hz});
const range = (start: number, duration: number) =>
  ({OTIO_SCHEMA: 'TimeRange.1', start_time: time(start), duration: time(duration)});
const original = JSON.stringify({
  OTIO_SCHEMA: 'Timeline.1', name: 'Speed', tracks: {OTIO_SCHEMA: 'Stack.1', children: [
    {OTIO_SCHEMA: 'Track.1', kind: 'Audio', children: [{
      OTIO_SCHEMA: 'Clip.1', source_range: range(1, frames),
      effects: [{OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: 2}],
      media_reference: {OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///Original.wav',
        available_range: range(0, 1 + frames * 2), metadata: {crispaudio: {channels: 1}}},
    }]},
  ]},
});

it('prevents a direct conversion from silently discarding the speed', () => {
  const cuts = {...readOtio(original), sampleRate: hz, frameRate: 25};
  expect(() => writeFcpxml(cuts)).toThrow(/speed changes/);
  expect(() => writeXmeml(cuts, 'de')).toThrow(/Tempoänderungen/);
  expect(() => toAaf(cuts)).toThrow('otio.speedChanged');
});

it('uses the normal-speed derivative for XML and requires a real link for AAF', async () => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  try {
    const buffer = new AudioBuffer({length: 1 + frames * 2, sampleRate: hz, numberOfChannels: 1});
    const source = {id: 's', name: 'Original', filePath: '/Original.wav', channels: 1, sampleRate: hz, buffer,
      duration: buffer.duration, peaks: {min: new Float32Array(), max: new Float32Array()}};
    const {project, sources} = await assembleTimedCutImport({
      project: {id: 'p', name: 'Speed', duration: 0, sampleRate: hz, frameRate: 25, masterEffects: [], tracks: []},
      cuts: readOtio(original), sources: new Map([['s', source]]), staged: new Map(), bindings: new Map([['media-0', 's']]),
    }, false, true, new AbortController().signal);
    const flat = projectCuts(project, sources);
    const filename = flat.media[0].name;
    expect(filename).toMatch(/^Speed-.*\.wav$/);
    expect(flat.media[0].url).toBeUndefined();
    expect(() => toAaf(flat)).toThrow('otio.aafLinks');
    for (const returned of [openFcpxml(writeFcpxml(flat).text).read(0),
      openXmeml(writeXmeml(projectCuts(project, sources, 'en', 'xmeml')).text).read(0)]) {
      expect(returned.media[0].name).toBe(filename);
      expect(returned.tracks[0].clips[0]).toMatchObject({sourceOffset: 0, duration: frames / hz});
      expect(returned.tracks[0].clips[0].speed).toBeUndefined();
    }
    flat.media[0].url = 'file:///' + filename;
    const edit = toAaf(flat);
    expect(edit.sources[0].url).toBe(flat.media[0].url);
    expect(edit.tracks[0].clips[0]).toMatchObject({offset: 0, length: frames});
  } finally {vi.unstubAllGlobals();}
});
