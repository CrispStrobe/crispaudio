import {expect, it} from 'vitest';
import {validGraphics} from '../../../src/lib/graphics';
import {applyCuts} from '../../../src/lib/interchange/applyCuts';
import {projectCuts} from '../../../src/lib/interchange/projectCuts';
import {openFcpxml} from '../../../src/lib/interchange/readFcpxml';
import {assembleCutImport, type CutReview} from '../../../src/lib/interchange/stageMedia';
import {writeFcpxml} from '../../../src/lib/interchange/writeFcpxml';
import {deserializeProject, serializeProject} from '../../../src/lib/projectFile';

const cue = `<caption lane="2" role="Subtitles.de" offset="7201s" duration="2s">
    <text> A &amp; <text-style ref="style">B</text-style>&#10;𐐷 &lt;C&gt; </text>
    <text-style-def id="style"><text-style italic="1"/></text-style-def>
    <note>private notes</note>
  </caption>`;
const text = ' A & B\n𐐷 <C> ';
function read(body = cue) {
  return openFcpxml(`<fcpxml version="1.10"><resources>
    <format id="f" frameDuration="1/25s"/>
    <asset id="v" name="Camera" start="7200s" duration="8s" hasVideo="1">
      <media-rep src="file:///picture.mov"/></asset></resources>
    <project name="News"><sequence format="f" tcStart="3600s" duration="3s"><spine>
      <asset-clip ref="v" offset="3600s" start="7201s" duration="2s">${body}</asset-clip>
      <gap offset="3602s" duration="1s"/>
    </spine></sequence></project></fcpxml>`).read(0);
}

function review(): CutReview {
  return {
    cuts: read(), project: {id: 'p', name: 'Session', duration: 0, tracks: [], sampleRate: 48000, masterEffects: []},
    sources: new Map(), bindings: new Map(),
    staged: new Map([['media-0', {kind: 'Video', info: {
      path: '/replacement.mov', duration: 8, has_video: true, channels: 0, sample_rate: 48000,
    }}]]),
  };
}

it('installs editable cues, saves and reopens them and exports only the selected lane', async () => {
  const before = review();
  const {project, sources} = assembleCutImport(before, false);
  expect(before.project.video).toBeUndefined();
  expect(project.video?.captions).toMatchObject({visible: true, locked: false, burnIn: false,
    cues: [{start: 0, end: 2, text}]});
  expect(validGraphics(project.video)).toBe(true);
  const saved = serializeProject(project, sources);
  expect(saved).not.toContain('private notes');
  const loaded = await deserializeProject(saved, {} as AudioContext);
  expect(loaded.project.video?.captions).toEqual(project.video?.captions);
  const lane = loaded.project.video!.captions!;
  lane.cues[0].text = 'Edited <&>\r\nשלום';
  lane.cues[0].speaker = 'private speaker';
  expect(writeFcpxml(projectCuts(loaded.project, sources)).text).not.toContain('<caption');
  const cuts = projectCuts(loaded.project, sources, 'en', 'fcpxmlCaptions');
  expect(cuts.captions).toEqual([{start: 0, end: 2, text: lane.cues[0].text}]);
  const xml = writeFcpxml(cuts).text;
  expect(xml).not.toContain('private speaker');
  expect(openFcpxml(xml).read(0).captions).toEqual(cuts.captions);
  lane.visible = false;
  expect(() => projectCuts(loaded.project, sources, 'en', 'fcpxmlCaptions')).toThrow('otio.captionUnavailable');
});

it('keeps the caption lane out of audio-only and deselected imports and refuses to overwrite an existing lane', () => {
  const input = review();
  expect(assembleCutImport(input, true).project.video).toBeUndefined();
  expect(assembleCutImport(input, false, true, true, false).project.video?.captions).toBeUndefined();
  const {project, sources} = assembleCutImport(input, false);
  const bindings = new Map([['media-0', 'legacy-video']]);
  const lane = project.video!.captions!;
  lane.locked = true;
  expect(() => applyCuts(input.cuts, project, sources, bindings)).toThrow('otio.captionUnavailable');
  const extra = assembleCutImport({...input, project, bindings, staged: new Map()}, false, true, true, false);
  expect(extra.project.video!.captions).toBe(lane);
});

it('carries an editable cue beyond the picture into the final gap', () => {
  const cuts = read(cue.replace('duration="2s"', 'duration="3s"'));
  const {project, sources} = assembleCutImport({...review(), cuts}, false);
  const result = openFcpxml(writeFcpxml(projectCuts(project, sources, 'en', 'fcpxmlCaptions')).text).read(0);
  expect(result.duration).toBe(3);
  expect(result.captions).toEqual([{start: 0, end: 3, text}]);
});

it('omits disabled cues with a warning and never serializes their content', () => {
  const cuts = read(cue.replace('lane="2"', 'lane="2" enabled="0"'));
  expect(cuts.captions).toBeUndefined();
  expect(cuts.warnings.join()).toContain('Disabled captions');
  expect(JSON.stringify(cuts)).not.toContain('private notes');
});

it.each([
  ['missing lane', cue.replace('lane="2"', '')],
  ['second block', cue.replace('</text>', '</text><text>Translation</text>')],
  ['roll-up', cue.replace('<text>', '<text display-style="roll-up">')],
  ['nested animation', cue.replace('>B<', '>B<param/><')],
  ['empty text', cue.replace(/<text>.*?<\/text>/, '<text>  </text>')],
  ['oversized text', cue.replace(/<text>.*?<\/text>/, '<text>' + 'a'.repeat(4001) + '</text>')],
  ['overlap', cue + cue],
  ['multiple roles', cue + cue.replace('de"', 'en"').replace('7201s', '7202s').replace('2s">', '1s">')],
  ['between frames', cue.replace('duration="2s"', 'duration="1/50s"')],
  ['before anchor', cue.replace('7201s', '7200s')],
  ['after anchor', cue.replace('7201s', '7203s')],
  ['beyond sequence', cue.replace('duration="2s"', 'duration="4s"')],
])('refuses unsupported caption input including %s', (_, input) => {
  expect(() => read(input)).toThrow();
});

it('rechecks limits before writing or applying a reviewed timeline', () => {
  const cuts = read();
  const first = cuts.captions![0];
  for (const captions of [[{...first, start: .02}], [{...first, end: NaN}], [first, first],
    [{...first, text: ' '}], Array(10001).fill(first)]) {
    expect(() => writeFcpxml({...cuts, captions})).toThrow(/Captions/);
    expect(() => assembleCutImport({...review(), cuts: {...cuts, captions}}, false)).toThrow('otio.bounds');
  }
  expect(() => writeFcpxml({...cuts, captions: [{...first, text: 'a\0b'}]})).toThrow(/character/);
});
