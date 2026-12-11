import {expect, it, vi} from 'vitest';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';
import {writeFcpxmlHierarchy} from '../../../src/lib/interchange/writeFcpxmlHierarchy';
import {applyCuts, matchCutMedia} from '../../../src/lib/interchange/applyCuts';
import {assembleCutImport} from '../../../src/lib/interchange/stageMedia';
import {serializeProject, deserializeProject} from '../../../src/lib/projectFile';
import type {AudioSource, TimelineProject} from '../../../src/types/audio';

vi.mock('@tauri-apps/plugin-fs', () => ({readFile: async () => new Uint8Array(8)}));

const unused = '<asset-clip ref="hidden" duration="4s"/>';
const xml = `<fcpxml version="1.11"><import-options><option key="copy" value="private"/></import-options>
  <resources>
    <format id="fmt" frameDuration="1/25s" width="1280" height="720"/>
    <asset id="cam" name="Camera" hasVideo="1" hasAudio="1" format="fmt" audioChannels="1" audioRate="48000"
        uid="private" start="123s" duration="10s">
      <media-rep kind="proxy-media" src="file:///private/proxy.mov"/>
      <media-rep src="file:///private/shoot.mov"><bookmark>private</bookmark></media-rep>
      <metadata><md key="com.apple.proapps.studio.reel" value="B17"/><md key="notes" value="private"/></metadata>
    </asset>
    <asset id="hidden" format="fmt" duration="10s" hasVideo="1"><media-rep src="file:///private/alternate.mov"/></asset>
    <asset id="out" hasAudio="1"><media-rep src="file:///private/unrelated.wav"/></asset>
    <media id="angles" uid="private"><multicam format="fmt" duration="4s">
      <mc-angle name="Unselected" angleID="alt">${unused}</mc-angle>
      <mc-angle angleID="one"><asset-clip name="Take" ref="cam" start="124s" duration="4s">
        <adjust-volume amount="-3dB"/><marker start="125s" value="Cue" note="private"/>
      </asset-clip></mc-angle>
      <mc-angle angleID="shared"><asset-clip ref="cam" start="126s" duration="4s"/></mc-angle>
    </multicam></media>
    <media id="nest"><sequence format="fmt" duration="4s"><spine>
      <mc-clip ref="angles" duration="4s"><mc-source angleID="one"/></mc-clip>
    </spine></sequence></media>
  </resources>
  <library location="file:///private"><event name="private">
    <project name="private"><sequence format="fmt"><spine><asset-clip ref="out" duration="1s"/></spine></sequence></project>
    <project name="Use this one" uid="private"><sequence format="fmt" duration="6s" tcStart="60s" audioRate="48k">
      <spine><ref-clip ref="nest" offset="60s" start="1s" duration="2s"/>
        <ref-clip ref="nest" offset="62s" start="0s" duration="2s"/>
        <sync-clip name="Together" offset="64s" start="1s" duration="2s">
          <asset-clip ref="cam" offset="0s" start="125s" duration="4s"/>
          <marker start="2s" duration="1/5s" value="Tail"/>
        </sync-clip>
      </spine>
    </sequence></project>
  </event></library>
</fcpxml>`;

const buffer = {
  length:480000, numberOfChannels:1, sampleRate:48000, duration:10,
  getChannelData:() => new Float32Array(480000),
} as unknown as AudioBuffer;
const ctx = {decodeAudioData: async () => buffer} as unknown as BaseAudioContext;
function fixture(text = xml) {
  const cuts = openFcpxml(text).read(1);
  const path = '/private/shoot.mov';
  const project: TimelineProject = {
    id:'p', name:'Studio', sampleRate:48000, duration:0, tracks:[], masterEffects:[],
    video:{path, duration:10, clips:[], session:{format:'test', version:1, tracks:[],
      video:{path, duration:10, channels:1, sample_rate:48000, has_video:true}}},
  };
  const sources = new Map([['a', {id:'a', name:'Camera', filePath:path, duration:10,
    channels:1, sampleRate:48000, buffer} as AudioSource]]);
  const bindings = matchCutMedia(cuts, project, sources);
  const result = applyCuts(cuts, project, sources, bindings);
  return {result, review:{project, cuts, sources, bindings, staged:new Map()}, sources};
}

it('rebuilds one renamed project with shared assets, hidden angles, repeated references and source markers', async () => {
  const {result, sources, review:{cuts}} = fixture();
  expect(result.fcpxmlHierarchy?.template).not.toMatch(/private|proxy-media|bookmark|unrelated|<library|import-options/);
  const data = serializeProject(result, sources, 'linked');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  const restored = await deserializeProject(data, ctx).finally(() => vi.unstubAllGlobals());
  const {project} = restored;
  project.name = 'Neue Fassung "A" & B';
  project.video!.path = '/New set/Ö # 100%.mov';
  restored.sources.get('a')!.filePath = project.video!.path;
  const {text, hierarchy, warnings} = writeFcpxmlHierarchy(project, restored.sources, 'de');
  expect(hierarchy).toMatchObject({version:'1.11', angles:3, offlineAssets:['hidden'], containers:cuts.containers});
  expect(warnings.join()).toContain('Offline-Quellen');
  expect(text).not.toMatch(/private|proxy-media|bookmark|unrelated|<library|import-options/);
  expect(text).toContain('file:///__CrispAudio_Offline__/hidden/alternate.mov');
  expect(text).toContain('file:///New%20set/%C3%96%20%23%20100%25.mov');
  expect(text).toContain('com.apple.proapps.studio.reel');
  expect(text.match(/<media id="nest"/g)).toHaveLength(1);
  expect(text.match(/<ref-clip /g)).toHaveLength(2);
  expect(text.match(/<asset id="cam"/g)).toHaveLength(1);
  expect(text.match(/ref="cam"/g)).toHaveLength(3);
  const reopened = openFcpxml(text);
  expect(reopened.names).toEqual([project.name]);
  const after = reopened.read(0);
  expect(after.tracks).toEqual(cuts.tracks);
  expect(after.markers).toEqual(cuts.markers);
  expect(after.containers).toEqual(cuts.containers);
  expect(after.media.map(m => m.url)).toEqual(Array(2).fill('file:///New%20set/%C3%96%20%23%20100%25.mov'));
});

it('refuses a stale hierarchy after any change to active cuts, levels, links, roles, clocks or canvas', () => {
  const {result, sources} = fixture();
  const changes: ((p: TimelineProject) => void)[] = [
    p => p.tracks[0].segments[0].sourceOffset += 1/48000,
    p => p.tracks[0].segments[0].startTime += 1/48000,
    p => p.tracks[0].segments[0].duration -= 1/48000,
    p => p.tracks[0].segments[0].gain = 0,
    p => p.tracks[0].segments[0].fadeOutDuration = .1,
    p => p.tracks[0].segments[0].sourceClock!.sourceStart = 120,
    p => p.tracks[0].segments[0].linkGroup = undefined,
    p => p.tracks[0].segments[0].name += '*',
    p => p.tracks[0].name = 'New Role',
    p => p.tracks[0].automation = [{time:0,value:0}],
    p => p.tracks[0].muted = true,
    p => p.tracks[0].solo = true,
    p => p.tracks[0].volume = 0,
    p => p.masterVolume = 0,
    p => p.tracks[0].output = 'muted-group',
    p => p.video!.clips!.splice(0,1),
    p => p.video!.clips![0].sourceOffset += 1/25,
    p => p.video!.tracks![0].visible = false,
    p => p.video!.width = 1920,
    p => p.sequenceStartSeconds = 120,
    p => p.frameRate = 24,
    p => p.minimumDuration = 20,
    p => p.markers!.pop(),
    p => p.sections![0].end += .1,
  ];
  for (const change of changes) {
    const copy = structuredClone(result);
    change(copy);
    expect(() => writeFcpxmlHierarchy(copy, sources), String(change)).toThrow(/flat FCPXML/);
  }
  expect(() => writeFcpxmlHierarchy(result, sources)).not.toThrow();
});

it('requires a consistent relink for a shared A/V asset and refuses source replacement at the same URL', () => {
  const {result, sources} = fixture();
  const original = sources.get('a')!;
  sources.set('copy', {...original, id:'copy'});
  result.tracks[0].segments[0].sourceId = 'copy';
  expect(() => writeFcpxmlHierarchy(result, sources)).toThrow(/no longer matches/);
  result.tracks[0].segments[0].sourceId = 'a';
  original.filePath = '/guide.wav';
  expect(() => writeFcpxmlHierarchy(result, sources)).toThrow(/different files/);
  original.filePath = undefined;
  expect(() => writeFcpxmlHierarchy(result, sources, 'de')).toThrow(/verschiedene Dateien/);
});

it('retains a graph only on full, unmodified import to an empty edit', () => {
  const {review, result} = fixture();
  expect(assembleCutImport(review, false).project.fcpxmlHierarchy).toBeDefined();
  expect(assembleCutImport(review, false, true, false).project.fcpxmlHierarchy).toBeUndefined();
  for (const conflict of [{frameRate:24}, {sequenceStartSeconds:10}, {minimumDuration:12}]) {
    const project = {...review.project, ...conflict};
    expect(assembleCutImport({...review, project}, false).project.fcpxmlHierarchy).toBeUndefined();
  }
  expect(assembleCutImport(review, true).project.fcpxmlHierarchy).toBeUndefined();
  expect(assembleCutImport(review, false, false).project.fcpxmlHierarchy).toBeUndefined();
  expect(assembleCutImport({...review, project:result}, false).project.fcpxmlHierarchy).toBeUndefined();
});

it('keeps flat import available when alternate definitions are unsafe or incomplete', () => {
  for (const clip of [
    '<asset-clip ref="missing" duration="4s"/>',
    '<asset-clip ref="hidden" duration="4s"><filter-audio ref="fx"/></asset-clip>',
    '<asset-clip ref="hidden" duration="4s" src="file:///private"/>',
    '<ref-clip ref="nest" duration="4s"/>',
    '<asset-clip ref="hidden" duration="broken"/>',
    '<asset-clip ref="hidden" duration="-1s"/>',
    '<asset-clip ref="hidden" duration="11s"/>',
    '<asset-clip ref="hidden" duration="4s" offset="9000s"/>',
    '<asset-clip ref="hidden" duration="4s" lane="broken"/>',
    '<asset-clip ref="hidden" duration="4s" lane="1"/>',
    '<asset-clip ref="hidden" duration="4s" tcFormat="DF"/>',
    '<asset-clip ref="hidden" duration="4s" audioStart="1000s" audioDuration="1s"/>',
    '<asset-clip ref="hidden" duration="4s" audioStart="1s" audioDuration="1s"/>',
    '<asset-clip ref="hidden" duration="3s"/><asset-clip ref="hidden" offset="2s" duration="2s"/>',
    '<asset-clip ref="hidden" duration="4s"><project name="unwanted"/></asset-clip>',
  ]) {
    const cuts = openFcpxml(xml.replace(unused, clip)).read(1);
    expect(cuts.containers).toHaveLength(5);
    expect(cuts.fcpxmlHierarchy).toBeUndefined();
  }
});

it('refuses stored URLs, unrelated resource injection and altered graph data on project load and export', async () => {
  const {result, sources} = fixture();
  const saved = result.fcpxmlHierarchy!;
  const tampered = [
    {...saved, version:2}, {...saved, original:'file:///private'}, {...saved, sourceIds:[]}, {...saved, sourceIds:[0,1]},
    {...saved, template:saved.template.replace('__CrispAudio_Offline__', 'private')},
    {...saved, template:saved.template.replace('</resources>', '<locator id="bad" url="file:///private"/></resources>')},
    {...saved, template:saved.template.replace('<mc-angle', '<!-- private --><mc-angle')},
    {...saved, template:saved.template.replace('<!DOCTYPE fcpxml>', '<!DOCTYPE fcpxml SYSTEM "remote">')},
  ];
  for (const data of tampered) {
    const project = {...result, fcpxmlHierarchy:data} as TimelineProject;
    const json = JSON.stringify({format:'crispaudio-project', version:3, sources:[], project});
    await expect(deserializeProject(json, ctx)).rejects.toThrow();
    expect(() => serializeProject(project, sources, 'linked')).toThrow();
    expect(() => writeFcpxmlHierarchy(project, sources)).toThrow();
  }
});

it('round-trips an embedded recorder with offline media and retains a shared camera definition', async () => {
  const text = xml.replace('<mc-source angleID="one"/>','<mc-source angleID="one" srcEnable="audio"/>')
    .replace('<asset-clip ref="cam" offset="0s"', '<asset-clip ref="cam" srcEnable="audio" offset="0s"');
  const {review} = fixture(text);
  const project = applyCuts(review.cuts, {...review.project, video:undefined}, review.sources, review.bindings);
  const stored = serializeProject(project, review.sources);
  expect(stored).not.toContain('/private/');
  const reopened = await deserializeProject(stored, ctx);
  const returned = writeFcpxmlHierarchy(reopened.project, reopened.sources);
  expect(returned.hierarchy.offlineAssets.sort()).toEqual(['cam', 'hidden']);
  expect(returned.text).not.toContain('/private/');
  expect(openFcpxml(returned.text).read(0).tracks).toEqual(review.cuts.tracks);
});

it('bounds references even when a dormant angle hides an exponentially repeated sequence', () => {
  let nested = '';
  let item = unused;
  for (let i = 0; i < 8; i++) {
    nested += `<media id="branch${i}"><sequence format="fmt" duration="40s">
      <spine>${item.repeat(10)}</spine></sequence></media>`;
    item = `<ref-clip ref="branch${i}" duration="4s"/>`;
  }
  const cuts = openFcpxml(xml.replace(unused, item).replace('</resources>', nested + '</resources>')).read(1);
  expect(cuts.fcpxmlHierarchy).toBeUndefined();
  expect(cuts.containers).toHaveLength(5);
});

it('requires relinked files to cover the declared asset and dormant windows beyond the applied trim', () => {
  for (const [document, length] of [
    [xml, 10], [xml.replace('start="123s" duration="10s"', 'start="123s"'), 7],
  ] as const) {
    const {result, sources} = fixture(document);
    const audio = sources.get('a')!;
    const camera = result.video!;
    // The visible cuts stop at five seconds. The shared angle needs seven
    // seconds. With explicit file metadata we must cover all ten seconds.
    for (const source of [camera, audio]) {
      source.duration = length - 1/48000;
      expect(() => writeFcpxmlHierarchy(result, sources)).toThrow(/flat FCPXML/);
      source.duration = length;
      expect(() => writeFcpxmlHierarchy(result, sources)).not.toThrow();
    }
  }
});

it('checks the full split sound window even when the source duration is unspecified', () => {
  const split = xml.replace('start="123s" duration="10s"', 'start="123s"')
    .replace('start="126s" duration="4s"', 'start="126s" duration="4s" audioStart="127s" audioDuration="3s"');
  const {result, sources} = fixture(split);
  const audio = sources.get('a')!;
  audio.duration = 7;
  expect(() => writeFcpxmlHierarchy(result, sources)).not.toThrow();
  const longer = fixture(split.replace('audioDuration="3s"', 'audioDuration="4s"')
    .replace('duration="4s" audioStart="127s"', 'duration="4s" audioStart="128s"')
    .replace('multicam format="fmt" duration="4s"', 'multicam format="fmt" duration="6s"'));
  longer.sources.get('a')!.duration = 8;
  expect(longer.result.fcpxmlHierarchy).toBeDefined();
  expect(() => writeFcpxmlHierarchy(longer.result, longer.sources)).toThrow(/flat FCPXML/);
});

it('allows one resampler rounding frame only when decoding at a different sample rate', () => {
  const {result, sources} = fixture();
  const audio = sources.get('a')!;
  audio.sampleRate = 44100;
  audio.duration = 10 - 1/44100;
  expect(() => writeFcpxmlHierarchy(result, sources)).not.toThrow();
  audio.duration = 10 - 2/44100;
  expect(() => writeFcpxmlHierarchy(result, sources)).toThrow(/flat FCPXML/);
});
