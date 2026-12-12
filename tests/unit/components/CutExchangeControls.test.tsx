import {extractedAaf} from '../../fixtures/extractedAaf';
import {Blob as NodeBlob} from 'node:buffer';
import {webcrypto} from 'node:crypto';
import {RecallBuffer, recallFixture} from '../../fixtures/sourcePluginRecall';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {CutExchangeControls} from '../../../src/components/timeline/CutExchangeControls';
import {useProjectStore} from '../../../src/stores/projectStore';
import {useUIStore} from '../../../src/stores/uiStore';
import {deserializeProject, serializeProject} from '../../../src/lib/projectFile';
import {OTIO_MAX_BYTES} from '../../../src/lib/interchange/readOtio';
import type {AudioSource} from '../../../src/types/audio';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({t: (key: string) => key, i18n: {language: 'en'}}),
  initReactI18next: {type: '3rdParty', init: () => {}},
}));
const {open, invoke, saveText, saveNative} = vi.hoisted(() => ({open: vi.fn(), invoke: vi.fn(), saveText: vi.fn(), saveNative: vi.fn()}));
vi.mock('../../../src/lib/nativeDialog', () => ({open, saveNative}));
vi.mock('@tauri-apps/api/core', () => ({invoke}));
vi.mock('../../../src/lib/transcript', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/lib/transcript')>(), saveText,
}));

const rt = (value: number, rate = 48000) => ({OTIO_SCHEMA: 'RationalTime.1', value, rate});
function track(kind: 'Audio' | 'Video', url: string) {
  return {OTIO_SCHEMA: 'Track.1', name: kind + ' 1', kind, children: [{
    OTIO_SCHEMA: 'Clip.1', name: 'Edit',
    source_range: {OTIO_SCHEMA: 'TimeRange.1', start_time: rt(480), duration: rt(48000)},
    media_reference: {OTIO_SCHEMA: 'ExternalReference.1', target_url: url},
  }]};
}
function timeline(...tracks: ReturnType<typeof track>[]) {
  return JSON.stringify({OTIO_SCHEMA: 'Timeline.1', name: 'News', global_start_time: rt(90000,25),
    tracks: {OTIO_SCHEMA: 'Stack.1', children: tracks}});
}
const dialogue = track('Audio', 'file:///Mic.wav');
const video = track('Video', 'file:///Camera.mov');
const button = (name: string) => screen.getByRole('button', {name});
const choose = (file: object) =>
  fireEvent.change(document.querySelector('input[accept=".otio"]')!, {target: {files: [file]}});
async function review(...tracks: ReturnType<typeof track>[]) {
  choose({size: 1024, text: async () => timeline(...tracks)});
  await screen.findByText('News');
}
beforeEach(() => {
  vi.clearAllMocks();
  const project = {...useProjectStore.getInitialState().project, sampleRate: 48000};
  const source = {id:'s', name:'Mic', filePath:'/Mic.wav', duration:10, channels:1, sampleRate:48000} as AudioSource;
  useProjectStore.getState().loadProjectState(project, new Map([['s', source]]));
  useProjectStore.temporal.getState().clear();
  useUIStore.setState({timelineRecording: false});
});
afterEach(cleanup);

it('reviews loaded media before one additive undoable edit, then exports the selected schema', async () => {
  const before = useProjectStore.getState();
  render(<CutExchangeControls desktop={false}/>);
  await review(dialogue);
  expect(useProjectStore.getState()).toBe(before);
  fireEvent.click(button('otio.apply'));
  expect(screen.getByText('otio.done')).toBeInTheDocument();
  const after = useProjectStore.getState();
  expect(after.project.sequenceStartSeconds).toBe(3600);
  expect(after.project.tracks[0].segments[0]).toMatchObject({sourceId:'s', sourceOffset:0.01});
  expect(after.sources).toBe(before.sources);
  expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project).toBe(before.project);
  act(() => useProjectStore.temporal.getState().redo());
  expect(useProjectStore.getState().project).toBe(after.project);
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target: {value: 'Clip.2'}});
  saveText.mockResolvedValue(undefined);
  fireEvent.click(button('delivery.saveCuts'));
  const saved = JSON.parse(saveText.mock.calls[0][0]);
  expect(saved.tracks.children[0].children[0].OTIO_SCHEMA).toBe('Clip.2');
  expect(saved.global_start_time.value).toBe(90000);
});

it('loads no referenced files on its own and handles manual assignment and audio-only selection', async () => {
  render(<CutExchangeControls desktop={false}/>);
  await review(track('Audio', 'https://example.invalid/Mic.wav'), video);
  expect(button('otio.apply')).toBeDisabled();
  expect(invoke).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox'), {target: {value:'s'}});
  expect(button('otio.apply')).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(button('otio.apply'));
  expect(useProjectStore.getState().project.tracks).toHaveLength(1);
  expect(useProjectStore.getState().project.video).toBeUndefined();
});

it('stages the chosen desktop camera with no uncut clip or automatic camera audio', async () => {
  const initial = useProjectStore.getState();
  open.mockResolvedValue('/picked.mov');
  invoke.mockResolvedValue({duration:5, channels:2, has_video:true, sample_rate:48000});
  render(<CutExchangeControls desktop/>);
  await review(video);
  fireEvent.click(screen.getByRole('button', {name:/otio.locate/}));
  await screen.findByText('/picked.mov');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('probe_media', {path:'/picked.mov'});
  expect(useProjectStore.getState()).toBe(initial);
  fireEvent.click(button('otio.apply'));
  const {project} = useProjectStore.getState();
  expect(project.tracks).toHaveLength(0);
  expect(project.video?.path).toBe('/picked.mov');
  expect(project.video?.clips).toHaveLength(1);
  expect(project.video?.clips?.[0].duration).toBe(1);
  const json = serializeProject(project, new Map());
  const ctx = {} as AudioContext;
  const reopened = await deserializeProject(json, ctx);
  expect(reopened.project.sequenceStartSeconds).toBe(3600);
  await expect(deserializeProject(json.replace('"sequenceStartSeconds":3600','"sequenceStartSeconds":-1'),ctx))
    .rejects.toThrow('Invalid sequence start time');
});

it('keeps a short-source failure in review, then cancels without any project change', async () => {
  const initial = useProjectStore.getState();
  open.mockResolvedValue('/short.mov');
  invoke.mockResolvedValue({duration:0.8, channels:0, has_video:true, sample_rate:48000});
  render(<CutExchangeControls desktop/>);
  await review(video);
  fireEvent.click(screen.getByRole('button',{name:/otio.locate/}));
  await screen.findByText('/short.mov');
  fireEvent.click(button('otio.apply'));
  expect(screen.getByRole('alert')).toHaveTextContent('otio.bounds');
  fireEvent.click(button('common.cancel'));
  expect(useProjectStore.getState()).toBe(initial);
  expect(screen.queryByText('News')).toBeNull();
});

it.each(['project','sources','recording','playback'])('invalidates on transient %s changes', async kind => {
  render(<CutExchangeControls desktop={false}/>);
  await review(dialogue);
  const {project, sources} = useProjectStore.getState();
  act(() => {
    if (kind === 'recording') {
      useUIStore.setState({timelineRecording:true});
      useUIStore.setState({timelineRecording:false});
    } else if (kind === 'playback') {
      useProjectStore.setState({isPlaying:true});
      useProjectStore.setState({isPlaying:false});
    } else if (kind === 'sources') {
      useProjectStore.setState({sources:new Map(sources)});
      useProjectStore.setState({sources});
    } else {
      useProjectStore.setState({project:{...project}});
      useProjectStore.temporal.getState().undo();
    }
  });
  expect(screen.queryByText('otio.apply')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('otio.stale');
  expect(useProjectStore.getState().project).toBe(project);
});

it('bounds file reads before allocation and isolates cancelled reads', async () => {
  const text = vi.fn();
  render(<CutExchangeControls desktop={false}/>);
  choose({size: OTIO_MAX_BYTES + 1, text});
  expect(screen.getByRole('alert')).toHaveTextContent('otio.large');
  expect(text).not.toHaveBeenCalled();
  let finish!: (data: string) => void;
  choose({size: 1, text: () => new Promise<string>(resolve => {finish = resolve;})});
  fireEvent.click(button('common.cancel'));
  await act(async () => finish(timeline(dialogue)));
  expect(screen.queryByText('News')).toBeNull();
  choose({size: 4, text: async () => 'xxxx'});
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/JSON/));
});

const xmlProject = `<xmeml version="4"><project><children>
  <sequence><name>Nested</name><rate><timebase>25</timebase></rate>
    <media><audio><track><transitionitem/></track></audio></media></sequence>
  <sequence><name>Interview</name><rate><timebase>25</timebase></rate>
    <timecode><string>01:00:00:00</string></timecode>
    <media><audio><track><clipitem id="a"><name>Intro</name><start>75</start><end>100</end><in>50</in><out>75</out>
      <file id="f"><name>Mic</name><pathurl>file://localhost/Mic.wav</pathurl><duration>250</duration>
        <timecode><string>02:00:00:00</string><reel><name>AB</name></reel></timecode></file>
    </clipitem></track></audio></media></sequence>
  </children></project></xmeml>`;

async function chooseXml() {
  fireEvent.change(document.querySelector('input[accept*=".xml"]')!,
    {target: {files: [{size: xmlProject.length, text: async () => xmlProject}]}});
  return await screen.findByRole('combobox', {name:'otio.sequence'});
}

it('selects one XML sequence, recovers from an unsupported choice and saves the reviewed XML and report', async () => {
  const before = useProjectStore.getState();
  render(<CutExchangeControls desktop={false}/>);
  const select = await chooseXml();
  expect(screen.queryByText('otio.apply')).toBeNull();
  fireEvent.change(select, {target: {value:'0'}});
  expect(screen.getByRole('alert')).toHaveTextContent(/Nested/);
  fireEvent.change(select, {target: {value:'1'}});
  expect(screen.queryByRole('alert')).toBeNull();
  expect(useProjectStore.getState()).toBe(before);
  expect(button('otio.apply')).toBeEnabled();
  saveText.mockResolvedValue(undefined);
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({direction:'import', sequence:'Interview', missing:0, clips:1});
  fireEvent.click(button('otio.apply'));
  expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
  const after = useProjectStore.getState().project;
  expect(after.tracks[0].segments[0]).toMatchObject({
    sourceOffset:2, duration:1, startTime:3, sourceClock:{sourceStart:7200, reel:'AB'},
  });
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target:{value:'xmeml'}});
  fireEvent.click(button('otio.saveXml'));
  const [text, , ext] = saveText.mock.calls[1];
  expect(ext).toBe('xml');
  expect(text).toContain('<xmeml version="5">');
  expect(text).toContain('<string>02:00:00:00</string>');
  expect(text).toContain('<string>01:00:00:00</string>');
  expect(text).toContain('<in>50</in><out>75</out>');
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[2][0])).toMatchObject({
    format:'xmeml v5', direction:'export', fps:25, startSeconds:3600, warnings:expect.any(Array),
  });
  act(() => useProjectStore.temporal.getState().undo());
  expect(screen.queryByText('otio.saveXml')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('otio.stale');
  expect(useProjectStore.getState().project).toBe(before.project);
  act(() => useProjectStore.temporal.getState().redo());
  expect(useProjectStore.getState().project).toBe(after);
});

it('clears previous bindings and pending selection on XML sequence change or cancellation', async () => {
  const before = useProjectStore.getState();
  render(<CutExchangeControls desktop={false}/>);
  const select = await chooseXml();
  fireEvent.change(select, {target:{value:'1'}});
  fireEvent.change(screen.getAllByRole('combobox')[1], {target:{value:''}});
  expect(button('otio.apply')).toBeDisabled();
  fireEvent.change(select, {target:{value:'0'}});
  expect(screen.queryByText('otio.apply')).toBeNull();
  fireEvent.change(select, {target:{value:'1'}});
  expect(button('otio.apply')).toBeEnabled();
  fireEvent.click(button('common.cancel'));
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(useProjectStore.getState()).toBe(before);
});

it('keeps format selection available when a cut cannot fit the XML grid', async () => {
  render(<CutExchangeControls desktop={false}/>);
  await review({...dialogue, children:[{...dialogue.children[0],
    source_range:{...dialogue.children[0].source_range, duration:rt(1)}}]});
  fireEvent.click(button('otio.apply'));
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target:{value:'xmeml'}});
  expect(screen.getByRole('alert')).toHaveTextContent('OTIO');
  expect(screen.queryByText('otio.saveXml')).toBeNull();
  fireEvent.change(screen.getByRole('combobox'), {target:{value:'Clip.2'}});
  expect(button('delivery.saveCuts')).toBeEnabled();
});

it('records destination clock differences and omitted picture on the import report', async () => {
  const initial = useProjectStore.getState().project;
  useProjectStore.setState({project:{...initial, frameRate:24, sequenceStartSeconds:0}});
  render(<CutExchangeControls desktop={false}/>);
  await review(dialogue, video);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByText('otio.clockConflict')).toBeInTheDocument();
  saveText.mockResolvedValue(undefined);
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({
    warnings:['otio.omitPicture','otio.clockConflict'], audioOnly:true, clips:1, tracks:1, missing:0,
  });
  fireEvent.click(button('otio.apply'));
  expect(useProjectStore.getState().project).toMatchObject({frameRate:24, sequenceStartSeconds:0});
});

it('reads only a bundle root, applies a sample-accurate cut and exports a distinct FCPXML report', async () => {
  render(<CutExchangeControls desktop={false}/>);
  const folder = document.querySelector('input[type=file]:not([accept])')!;
  const nested = {webkitRelativePath:'Edit.fcpxmld/nested/Info.fcpxml', text:vi.fn()};
  const media = {webkitRelativePath:'Edit.fcpxmld/Media/Mic.wav', text:vi.fn()};
  const info = {webkitRelativePath:'Edit.fcpxmld/Info.fcpxml', size:1024, text:vi.fn(async () =>
    `<fcpxml version="1.11"><resources><format id="f" frameDuration="1/25s"/>
    <asset id="m" name="Mic" hasAudio="1" audioRate="48000" duration="10s">
    <media-rep src="file:///Mic.wav"/></asset></resources>
    <project name="Return"><sequence format="f" duration="5s" tcStart="3600s">
    <spine><gap offset="3600s" duration="5s" start="20s">
      <asset-clip ref="m" lane="-1" offset="23s" start="1/48000s" duration="1s"/>
    </gap></spine></sequence></project></fcpxml>`)};
  fireEvent.change(folder, {target:{files:[nested, media]}});
  expect(screen.getByRole('alert')).toHaveTextContent('otio.bundleError');
  fireEvent.change(folder, {target:{files:[info, info]}});
  expect(info.text).not.toHaveBeenCalled();
  fireEvent.change(folder, {target:{files:[nested, info, media]}});
  await screen.findByText('Return');
  expect(nested.text).not.toHaveBeenCalled();
  expect(media.text).not.toHaveBeenCalled();
  expect(info.text).toHaveBeenCalledOnce();
  saveText.mockResolvedValue(undefined);
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({format:'fcpxml', missing:0, startSeconds:3600});
  fireEvent.click(button('otio.apply'));
  expect(useProjectStore.getState().project.tracks[0].segments[0]).toMatchObject({startTime:3,sourceOffset:1/48000});
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target:{value:'fcpxml'}});
  fireEvent.click(button('otio.saveFcpx'));
  expect(saveText.mock.calls[1][2]).toBe('fcpxml');
  expect(saveText.mock.calls[1][0]).toContain('start="1/48000s"');
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[2][0])).toMatchObject({format:'FCPXML 1.10', clips:1});
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project.tracks).toHaveLength(0);
  expect(screen.queryByText('otio.saveFcpx')).toBeNull();
});

async function chooseEdl() {
  const edl = [
    'TITLE: Interview 7', 'FCM: NON-DROP FRAME',
    '001  ROLL01 V C 02:00:02:00 02:00:03:00 01:00:00:00 01:00:01:00',
    '* FROM CLIP NAME: Wide', '* FROM CLIP: file:///original.mov',
  ].join('\r\n');
  fireEvent.change(document.querySelector('input[accept=".edl"]')!,
    {target: {files: [{size: edl.length, text: async () => edl}]}});
  return screen.findByRole('combobox', {name: 'otio.edlRate'});
}

it('requires an EDL rate and verifies file starts before applying or saving the reel map', async () => {
  const initial = useProjectStore.getState().project;
  render(<CutExchangeControls desktop/>);
  const rate = await chooseEdl();
  expect(rate).toHaveValue('');
  expect(screen.queryByText('otio.apply')).toBeNull();
  fireEvent.change(rate, {target: {value: '25'}});
  expect(screen.getByText('Interview 7')).toBeInTheDocument();
  expect(open).not.toHaveBeenCalled();
  open.mockResolvedValue('/picked.mov');
  invoke.mockResolvedValue({duration: 5, channels: 0, has_video: true, sample_rate: 48000});
  fireEvent.click(screen.getByRole('button', {name: /otio.locate/}));
  await screen.findByText('/picked.mov');
  fireEvent.click(button('otio.apply'));
  expect(screen.getByRole('alert')).toHaveTextContent('otio.bounds');
  const start = screen.getByRole('textbox', {name: /otio.edlSource/});
  fireEvent.change(start, {target: {value: '02:00:03:00'}});
  expect(start).toBeInvalid();
  expect(button('otio.apply')).toBeDisabled();
  expect(button('otio.report')).toBeDisabled();
  fireEvent.change(start, {target: {value: '02:00:00:00'}});
  expect(start).toBeValid();
  saveText.mockResolvedValue(undefined);
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({
    format: 'CMX 3600', fps: 25, startSeconds: 3600, reels: [{reel: 'ROLL01', sourceStart: 7200}],
  });
  expect(useProjectStore.getState().project).toBe(initial);
  fireEvent.click(button('otio.apply'));
  const project = useProjectStore.getState().project;
  expect(project.video?.clips?.[0]).toMatchObject({
    sourceOffset: 2, duration: 1, startTime: 0, sourceClock: {sourceStart: 7200, reel: 'ROLL01'},
  });
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target: {value: 'edl'}});
  fireEvent.click(button('otio.saveEdl'));
  const [text, , ext] = saveText.mock.calls[1];
  expect(ext).toBe('edl');
  expect(text).toContain('02:00:02:00 02:00:03:00 01:00:00:00 01:00:01:00');
  expect(text).toContain('* FROM CLIP: file:///picked.mov');
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[2][0])).toMatchObject({
    direction: 'export', format: 'CMX 3600', tracks: 1, clips: 1, markers: 0,
    reels: [{id: 'ROLL01', url: 'file:///picked.mov'}],
  });
  act(() => useProjectStore.temporal.getState().undo());
  expect(screen.queryByText('otio.saveEdl')).toBeNull();
  expect(useProjectStore.getState().project).toBe(initial);
});

it('discards EDL assignments on rate change and asks which picture layer to export', async () => {
  render(<CutExchangeControls desktop/>);
  open.mockResolvedValue('/camera.mov');
  invoke.mockResolvedValue({duration: 10, channels: 0, has_video: true, sample_rate: 48000});
  const rate = await chooseEdl();
  fireEvent.change(rate, {target: {value: '24'}});
  fireEvent.click(screen.getByRole('button', {name: /otio.locate/}));
  await screen.findByText('/camera.mov');
  fireEvent.change(rate, {target: {value: '25'}});
  expect(button('otio.apply')).toBeDisabled();
  expect(screen.queryByText('/camera.mov')).toBeNull();
  fireEvent.click(button('common.cancel'));
  await review(video, track('Video', 'file:///other.mov'));
  for (const [i, pick] of screen.getAllByRole('button', {name: /otio.locate/}).entries()) {
    open.mockResolvedValue('/camera-' + i + '.mov');
    fireEvent.click(pick);
    await screen.findByText('/camera-' + i + '.mov');
  }
  fireEvent.click(button('otio.apply'));
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target: {value: 'edl'}});
  expect(screen.queryByText('otio.saveEdl')).toBeNull();
  const lane = screen.getByRole('combobox', {name: 'otio.edlLane'});
  saveText.mockResolvedValue(undefined);
  for (const i of [1, 0]) {
    fireEvent.change(lane, {target: {value: String(i)}});
    fireEvent.click(button('otio.saveEdl'));
    const doc = saveText.mock.calls.at(-1)![0];
    expect(doc).toContain('file:///camera-' + i + '.mov');
    expect(doc).not.toContain('file:///camera-' + (1 - i) + '.mov');
  }
});

it('invalidates even the pre-parse rate prompt on playback', async () => {
  render(<CutExchangeControls desktop={false}/>);
  await chooseEdl();
  act(() => useProjectStore.setState({isPlaying: true}));
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('otio.stale');
  act(() => useProjectStore.setState({isPlaying: false}));
});

const aaf = {
  name: 'AAF import', clock: {frame:90000, num:25, den:1, drop:false, sub:null},
  sources: [{name:'Mic', rate:48000, channels:1, frames:480000, url:'file:///Mic.wav', reel:'R', clock:null}],
  tracks: [{name:'Studio', rate:48000, length:48001,
    clips:[{source:0, name:'Spoken', start:1, offset:17, length:48000}]}],
};
it('reviews native AAF with inert locators, applies once, then requires exact media confirmation', async () => {
  const before = useProjectStore.getState();
  render(<CutExchangeControls desktop/>);
  open.mockResolvedValueOnce('/a.aaf');
  invoke.mockResolvedValueOnce(aaf);
  fireEvent.click(button('otio.importAaf'));
  await screen.findByText('AAF import');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('import_linked_aaf', {path:'/a.aaf'});
  expect(useProjectStore.getState()).toBe(before);
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0]).aaf).toEqual(aaf);
  fireEvent.click(button('otio.apply'));
  expect(useProjectStore.getState().project.tracks[0].segments[0]).toMatchObject({
    sourceId:'s', sourceOffset:17/48000, startTime:1/48000, name:'Spoken',
  });
  expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target: {value: 'aaf'}});
  expect(button('otio.saveAaf')).toBeDisabled();
  open.mockResolvedValueOnce(['/other/Mic.wav']);
  fireEvent.click(button('otio.aafPick'));
  await screen.findByText('otio.aafSelection');
  expect(button('otio.saveAaf')).toBeDisabled();
  open.mockResolvedValueOnce(['/Mic.wav']);
  fireEvent.click(button('otio.aafPick'));
  await waitFor(() => expect(button('otio.saveAaf')).toBeEnabled());
  saveNative.mockResolvedValueOnce('/edit.aaf');
  invoke.mockResolvedValueOnce(undefined);
  fireEvent.click(button('otio.saveAaf'));
  await screen.findByText('otio.aafSaved');
  expect(invoke).toHaveBeenLastCalledWith('export_linked_aaf', {edit: {...aaf, name: before.project.name},
    selected:['/Mic.wav'], output:'/edit.aaf'});
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project).toBe(before.project);
  expect(screen.queryByText('otio.saveAaf')).not.toBeInTheDocument();
});

it('does not expose AAF commands in web mode and discards late native reads after transport starts', async () => {
  const {rerender} = render(<CutExchangeControls desktop={false}/>);
  expect(screen.queryByText('otio.importAaf')).not.toBeInTheDocument();
  expect(screen.queryByText('otio.importEmbeddedAaf')).not.toBeInTheDocument();
  rerender(<CutExchangeControls desktop/>);
  open.mockResolvedValueOnce('/late.aaf');
  let resolve!: (value: unknown) => void;
  invoke.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  fireEvent.click(button('otio.importAaf'));
  await waitFor(() => expect(invoke).toHaveBeenCalled());
  act(() => useUIStore.setState({timelineRecording: true}));
  await act(async () => {resolve(aaf);});
  expect(screen.getByText('otio.stale')).toBeInTheDocument();
  expect(screen.queryByText('AAF import')).not.toBeInTheDocument();
  act(() => useUIStore.setState({timelineRecording: false}));
});

it('requires an explicit WAV destination and manual binding after extraction, even for a previously loaded path', async () => {
  const prior = useProjectStore.getState().sources.get('s')!;
  useProjectStore.setState({sources: new Map([['s', {...prior, filePath: '/tmp/Review/0001.wav'}]])});
  const before = useProjectStore.getState();
  render(<CutExchangeControls desktop/>);
  open.mockResolvedValueOnce('/incoming/News.aaf');
  fireEvent.click(button('otio.importEmbeddedAaf'));
  const folder = await screen.findByLabelText('otio.aafFolder');
  expect(folder).toHaveValue('News-PCM');
  expect(screen.getByText('otio.aafExtractNotice')).toBeVisible();
  fireEvent.change(folder, {target: {value: '../Review'}});
  expect(button('otio.aafExtract')).toBeDisabled();
  fireEvent.change(folder, {target: {value: 'Review'}});
  open.mockResolvedValueOnce(null);
  fireEvent.click(button('otio.aafExtract'));
  await waitFor(() => expect(button('otio.aafExtract')).toBeEnabled());
  expect(invoke).not.toHaveBeenCalled();
  open.mockResolvedValueOnce('/tmp/');
  const edit = {...aaf, sources: [{...aaf.sources[0], url: 'file:///tmp/Review/0001.wav'}]};
  invoke.mockResolvedValueOnce(edit);
  fireEvent.click(button('otio.aafExtract'));
  await screen.findByText('otio.aafExtracted');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('extract_aaf', {requestId: expect.any(String), path: '/incoming/News.aaf', output: '/tmp/Review'});
  expect(button('otio.apply')).toBeDisabled();
  expect(useProjectStore.getState()).toBe(before);
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({
    format: 'Embedded PCM AAF', aaf: edit, missing: 1, aafExtractionFolder: '/tmp/Review',
  });
  fireEvent.change(screen.getByRole('combobox'), {target: {value: 's'}});
  open.mockResolvedValueOnce(['/other/0001.wav']);
  fireEvent.click(button('otio.aafBatch'));
  await screen.findByText('otio.aafBatchError');
  expect(screen.getByRole('combobox')).toHaveValue('s');
  expect(useProjectStore.getState()).toBe(before);
  fireEvent.click(button('otio.apply'));
  expect(useProjectStore.getState().project.tracks[0].segments[0].sourceOffset).toBe(17/48000);
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project).toBe(before.project);
});

it('allows a fresh extraction folder on name collision and ignores late extraction results after playback starts', async () => {
  render(<CutExchangeControls desktop/>);
  open.mockResolvedValueOnce('C:\\edit.aaf').mockResolvedValueOnce('D:\\').mockResolvedValueOnce('D:\\');
  fireEvent.click(button('otio.importEmbeddedAaf'));
  const folder = await screen.findByLabelText('otio.aafFolder');
  invoke.mockRejectedValueOnce('otio.aafExists');
  fireEvent.click(button('otio.aafExtract'));
  await screen.findByText('otio.aafExists');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('extract_aaf', {requestId: expect.any(String), path: 'C:\\edit.aaf', output: 'D:\\edit-PCM'});
  fireEvent.change(folder, {target: {value: 'New'}});
  let finish!: (result: object) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
  fireEvent.click(button('otio.aafExtract'));
  await screen.findByText('otio.aafExtracting');
  expect(button('common.cancel')).toBeDisabled();
  invoke.mockResolvedValueOnce(true);
  act(() => useProjectStore.setState({isPlaying: true}));
  expect(invoke).toHaveBeenLastCalledWith('cancel_aaf_extraction', {requestId: invoke.mock.calls[1][1].requestId});
  await act(async () => finish(aaf));
  expect(screen.getByText('otio.stale')).toBeVisible();
  expect(screen.queryByText('otio.apply')).toBeNull();
  act(() => useProjectStore.setState({isPlaying: false}));
});

async function pendingExtraction() {
  const {unmount} = render(<CutExchangeControls desktop/>);
  open.mockResolvedValueOnce('/edit.aaf').mockResolvedValueOnce('/tmp');
  fireEvent.click(button('otio.importEmbeddedAaf'));
  await screen.findByText('otio.aafExtract');
  const job = Promise.withResolvers<typeof aaf>();
  invoke.mockReturnValueOnce(job.promise);
  fireEvent.click(button('otio.aafExtract'));
  await screen.findByText('otio.aafExtracting');
  return {...job, unmount, requestId: invoke.mock.calls[0][1].requestId};
}

it('retries an early extraction stop until the worker registers, then waits for its final result', async () => {
  const {reject, requestId} = await pendingExtraction();
  vi.useFakeTimers();
  try {
    invoke.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    fireEvent.click(button('otio.aafExtractStop'));
    await vi.advanceTimersByTimeAsync(99);
    expect(invoke).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(invoke.mock.calls.slice(1)).toEqual(Array(3).fill(['cancel_aaf_extraction', {requestId}]));
    expect(button('otio.aafStopping')).toBeDisabled();
    await act(async () => reject('otio.aafCancelled'));
    expect(screen.getByRole('alert')).toHaveTextContent('otio.aafExtractCancelled');
  } finally { vi.useRealTimers(); }
});

it('continues extraction cancellation after unmount without duplicating the in-flight request', async () => {
  const {resolve, unmount, requestId} = await pendingExtraction();
  const before = useProjectStore.getState();
  vi.useFakeTimers();
  try {
    invoke.mockRejectedValueOnce(new Error('IPC')).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    fireEvent.click(button('otio.aafExtractStop'));
    unmount();
    await vi.advanceTimersByTimeAsync(999);
    expect(invoke).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(invoke.mock.calls.slice(1)).toEqual(Array(3).fill(['cancel_aaf_extraction', {requestId}]));
    await act(async () => resolve(aaf));
    expect(useProjectStore.getState()).toBe(before);
  } finally { vi.useRealTimers(); }
});

it('restores Stop after an IPC failure and clears a pending retry if extraction publishes first', async () => {
  const {resolve} = await pendingExtraction();
  vi.useFakeTimers();
  try {
    invoke.mockRejectedValueOnce(new Error('IPC')).mockResolvedValueOnce(false);
    await act(async () => { fireEvent.click(button('otio.aafExtractStop')); });
    expect(button('otio.aafExtractStop')).toBeEnabled();
    await act(async () => { fireEvent.click(button('otio.aafExtractStop')); });
    await act(async () => resolve(aaf));
    await vi.advanceTimersByTimeAsync(500);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(screen.getByText('otio.aafExtracted')).toBeVisible();
    expect(screen.queryByText('otio.aafExtractCancelled')).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('ignores a delayed cancellation reply after the extraction has settled', async () => {
  const {reject} = await pendingExtraction();
  vi.useFakeTimers();
  try {
    const reply = Promise.withResolvers<boolean>();
    invoke.mockReturnValueOnce(reply.promise);
    fireEvent.click(button('otio.aafExtractStop'));
    await act(async () => reject('otio.aafSpace'));
    reply.resolve(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert')).toHaveTextContent('otio.aafSpace');
    expect(button('otio.aafExtract')).toBeEnabled();
  } finally { vi.useRealTimers(); }
});

it('requests cancellation of extraction by request id, waits for confirmation and permits a retry', async () => {
  const before = useProjectStore.getState();
  render(<CutExchangeControls desktop/>);
  open.mockResolvedValueOnce('/incoming/edit.aaf').mockResolvedValueOnce('/tmp').mockResolvedValueOnce('/tmp');
  fireEvent.click(button('otio.importEmbeddedAaf'));
  await screen.findByText('otio.aafExtract');
  let stop!: (reason: string) => void;
  invoke.mockImplementationOnce(() => new Promise((_, reject) => {stop = reject;}));
  fireEvent.click(button('otio.aafExtract'));
  await screen.findByText('otio.aafExtracting');
  const {requestId} = invoke.mock.calls[0][1];
  expect(requestId).toEqual(expect.any(String));
  invoke.mockResolvedValueOnce(true);
  fireEvent.click(button('otio.aafExtractStop'));
  expect(invoke).toHaveBeenLastCalledWith('cancel_aaf_extraction', {requestId});
  expect(button('otio.aafStopping')).toBeDisabled();
  expect(button('common.cancel')).toBeDisabled();
  expect(screen.queryByText('otio.aafExtractCancelled')).toBeNull();
  await act(async () => stop('otio.aafCancelled'));
  expect(screen.getByRole('alert')).toHaveTextContent('otio.aafExtractCancelled');
  expect(button('otio.aafExtract')).toBeEnabled();
  expect(screen.queryByText('otio.apply')).toBeNull();
  expect(useProjectStore.getState()).toBe(before);
  invoke.mockResolvedValueOnce(aaf);
  fireEvent.click(button('otio.aafExtract'));
  await screen.findByText('otio.aafExtracted');
  expect(invoke.mock.calls[2][1].requestId).not.toBe(requestId);
  expect(screen.queryByText('otio.aafExtractCancelled')).toBeNull();
});

const plan = {
  token: 'private-token', handles: 0, output: '/parent/Session/edit.aaf', copiedWavBytes: 96044,
  embedded: false, channels: 'keep', pcmBytes: 96000,
  media: [{name: '0001.wav', clipName: 'Edit', channel: null, frames: 48000, head: 0, tail: 0, duration: 48000,
    bits: 16, channels: 1, sampleRate: 48000}],
};
async function preparePackage(stereo = false) {
  if (stereo) {
    const source = useProjectStore.getState().sources.get('s')!;
    useProjectStore.setState({sources: new Map([['s', {...source, channels: 2}]])});
  }
  render(<CutExchangeControls desktop/>);
  await review(dialogue);
  fireEvent.click(button('otio.apply'));
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target: {value: 'aaf'}});
  fireEvent.click(screen.getByLabelText('otio.aafTrim'));
  expect(screen.queryByText('otio.saveAaf')).toBeNull();
  expect(button('otio.aafPreview')).toBeDisabled();
  open.mockResolvedValueOnce(['/Mic.wav']);
  fireEvent.click(button('otio.aafPick'));
  await waitFor(() => expect(button('otio.aafPreview')).toBeEnabled());
  const name = screen.getByLabelText('otio.aafFolder');
  fireEvent.change(name, {target: {value: '../parent'}});
  expect(button('otio.aafPreview')).toBeDisabled();
  fireEvent.change(name, {target: {value: 'Session'}});
  open.mockResolvedValueOnce('/parent');
}

it('previews embedded stereo as two independent mono cuts and publishes only the reviewed token', async () => {
  await preparePackage(true);
  fireEvent.click(screen.getByLabelText('otio.aafEmbed'));
  fireEvent.change(screen.getByLabelText('otio.aafChannels'), {target: {value: 'split'}});
  const media = ['left', 'right'].map((channel, i) => ({...plan.media[0], channel, name: '000' + (i + 1) + '.wav'}));
  invoke.mockResolvedValueOnce({...plan, embedded: true, channels: 'split', media, pcmBytes: 192000, copiedWavBytes: 0});
  fireEvent.click(button('otio.aafPreview'));
  await screen.findByText('otio.aafEmbedEstimate');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('preview_aaf_package', {
    edit: expect.any(Object), selected: ['/Mic.wav'], output: '/parent/Session', handles: 0, embedded: true, channels: 'split',
  });
  expect(screen.getByText('0001.wav').closest('li')).toHaveTextContent('Edit · 48000 Hz · 16 bit · otio.aafLeft');
  expect(screen.getByText('0002.wav').closest('li')).toHaveTextContent('Edit · 48000 Hz · 16 bit · otio.aafRight');
  invoke.mockResolvedValueOnce(undefined);
  fireEvent.click(button('otio.aafPublishEmbedded'));
  await screen.findByText('otio.aafSaved');
  expect(invoke).toHaveBeenLastCalledWith('export_aaf_package', {token: plan.token});
  fireEvent.click(button('otio.report'));
  expect(saveText.mock.calls[0][0]).not.toContain(plan.token);
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({
    format: 'Embedded PCM AAF', warnings: expect.arrayContaining(['otio.aafEmbedNotice', 'otio.aafSplitNotice']),
    aafDelivery: {saved: true, channels: 'split', embedded: true, preview: {pcmBytes: 192000, media}},
  });
});

it('invalidates the approval on channel and container changes and displays the embedded PCM limit', async () => {
  await preparePackage(true);
  const select = screen.getByLabelText('otio.aafChannels');
  fireEvent.change(select, {target: {value: 'left'}});
  invoke.mockResolvedValueOnce({...plan, channels: 'left'});
  fireEvent.click(button('otio.aafPreview'));
  await screen.findByText(plan.output);
  expect(invoke).toHaveBeenLastCalledWith('preview_aaf_package', expect.objectContaining({channels: 'left'}));
  invoke.mockResolvedValueOnce(true);
  fireEvent.change(select, {target: {value: 'right'}});
  expect(invoke).toHaveBeenLastCalledWith('cancel_aaf_package', {token: plan.token});
  expect(screen.queryByText('otio.aafPublish')).toBeNull();
  open.mockResolvedValueOnce('/parent');
  invoke.mockResolvedValueOnce({...plan, channels: 'right', token: 'right-token'});
  fireEvent.click(button('otio.aafPreview'));
  await screen.findByText(plan.output);
  invoke.mockResolvedValueOnce(true);
  fireEvent.click(screen.getByLabelText('otio.aafEmbed'));
  expect(invoke).toHaveBeenLastCalledWith('cancel_aaf_package', {token: 'right-token'});
  open.mockResolvedValueOnce('/parent');
  invoke.mockRejectedValueOnce('otio.aafEmbeddedLimit');
  fireEvent.click(button('otio.aafPreview'));
  await screen.findByText('otio.aafEmbeddedLimit');
  expect(invoke).toHaveBeenLastCalledWith('preview_aaf_package', expect.objectContaining({channels: 'right', embedded: true}));
  expect(screen.queryByText('otio.aafPublishEmbedded')).toBeNull();
});

it('previews only authorized files, reports actual handles without the token and publishes only the reviewed package', async () => {
  await preparePackage();
  invoke.mockResolvedValueOnce(plan);
  fireEvent.click(button('otio.aafPreview'));
  await screen.findByText(plan.output);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('preview_aaf_package', {
    edit: expect.any(Object), selected: ['/Mic.wav'], output: '/parent/Session', handles: 0,
  });
  fireEvent.click(button('otio.report'));
  expect(saveText.mock.calls[0][0]).not.toContain('private-token');
  expect(JSON.parse(saveText.mock.calls[0][0]).aafDelivery).toMatchObject({
    handles: 0, preview: {copiedWavBytes: 96044, media: plan.media},
  });
  invoke.mockResolvedValueOnce(true);
  fireEvent.change(screen.getByLabelText('otio.aafHandles'), {target: {value: '5'}});
  expect(invoke).toHaveBeenLastCalledWith('cancel_aaf_package', {token: plan.token});
  expect(screen.queryByText('otio.aafPublish')).toBeNull();
  open.mockResolvedValueOnce('/parent');
  invoke.mockResolvedValueOnce({...plan, handles: 5, token: 'new'});
  fireEvent.click(button('otio.aafPreview'));
  await screen.findByText(plan.output);
  invoke.mockResolvedValueOnce(undefined);
  fireEvent.click(button('otio.aafPublish'));
  await screen.findByText('otio.aafSaved');
  expect(invoke).toHaveBeenLastCalledWith('export_aaf_package', {token: 'new'});
  expect(screen.queryByText('otio.aafPublish')).toBeNull();
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[1][0]).aafDelivery).toMatchObject({handles: 5, saved: true});
});

it('cancels an active WAV copy and requires a fresh preview before retrying', async () => {
  await preparePackage();
  invoke.mockResolvedValueOnce(plan);
  fireEvent.click(button('otio.aafPreview'));
  await screen.findByText(plan.output);
  let stop!: (why: string) => void;
  invoke.mockImplementationOnce(() => new Promise((_, reject) => {stop = reject;}));
  fireEvent.click(button('otio.aafPublish'));
  expect(button('common.cancel')).toBeDisabled();
  invoke.mockResolvedValueOnce(true);
  fireEvent.click(button('otio.aafStop'));
  expect(invoke).toHaveBeenLastCalledWith('cancel_aaf_package', {token: plan.token});
  expect(screen.queryByText('otio.aafCancelled')).toBeNull();
  await act(async () => stop('otio.aafCancelled'));
  expect(screen.getByRole('alert')).toHaveTextContent('otio.aafCancelled');
  expect(screen.queryByText('otio.aafPublish')).toBeNull();
  expect(button('otio.aafPreview')).toBeEnabled();
});

it.each([true, false])('releases the package token on project invalidation, late response = %s', async late => {
  await preparePackage();
  let finish!: (plan: object) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
  fireEvent.click(button('otio.aafPreview'));
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  invoke.mockResolvedValueOnce(true);
  if (!late) await act(async () => finish(plan));
  act(() => useProjectStore.setState({sources: new Map()}));
  if (late) await act(async () => finish(plan));
  expect(invoke).toHaveBeenLastCalledWith('cancel_aaf_package', {token: plan.token});
  expect(screen.getByRole('alert')).toHaveTextContent('otio.stale');
  expect(screen.queryByText('otio.aafPublish')).toBeNull();
});

it('reviews one native Premiere sequence by identity, clears stale choices and adds editable cuts with one Undo', async () => {
  const initial = useProjectStore.getState();
  render(<CutExchangeControls desktop={false}/>);
  const xml = `<PremiereData><Project ObjectID="1"/>
    <Sequence ObjectUID="empty"><Name>Cut</Name></Sequence>
    <Sequence ObjectUID="S"><TrackGroups><TrackGroup><Second ObjectRef="2"/></TrackGroup></TrackGroups><Name>Cut</Name></Sequence>
    <AudioTrackGroup ObjectID="2"><TrackGroup><FrameRate>5292000</FrameRate><Tracks><Track ObjectURef="T"/></Tracks></TrackGroup></AudioTrackGroup>
    <AudioClipTrack ObjectUID="T"><ClipTrack><ClipItems><TrackItems><TrackItem ObjectRef="3"/></TrackItems></ClipItems></ClipTrack></AudioClipTrack>
    <AudioClipTrackItem ObjectID="3"><ClipTrackItem><TrackItem><Start>254016000000</Start><End>508032000000</End></TrackItem>
      <SubClip ObjectRef="4"/></ClipTrackItem></AudioClipTrackItem>
    <SubClip ObjectID="4"><Name>Speech</Name><Clip ObjectRef="5"/></SubClip>
    <AudioClip ObjectID="5"><Clip><Source ObjectRef="6"/><InPoint>5292000</InPoint><OutPoint>254021292000</OutPoint></Clip></AudioClip>
    <AudioMediaSource ObjectID="6"><MediaSource><Media ObjectURef="M"/></MediaSource></AudioMediaSource>
    <Media ObjectUID="M"><FilePath>/Mic.wav</FilePath></Media></PremiereData>`;
  const file = Object.assign(new NodeBlob([xml]), {name: 'Test.prproj'});
  const expand = () => fireEvent.click(screen.getByText('premiereInspector.title'));
  expand();
  fireEvent.change(document.querySelector('input[accept=".prproj"]')!, {target: {files: [file]}});
  const select = await screen.findByRole('combobox');
  expect(screen.queryByText('otio.apply')).toBeNull();
  fireEvent.click(button('premiereInspector.reviewCuts'));
  await screen.findByRole('alert');
  expect(useProjectStore.getState()).toBe(initial);
  expand();
  fireEvent.change(select, {target: {value: '1'}});
  fireEvent.click(button('premiereInspector.reviewCuts'));
  await screen.findByText('premiereInspector.selected');
  expect(button('otio.apply')).toBeEnabled();
  expect(invoke).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({
    format: 'PremiereData', premiere: {key: 'uid:S', tracks: [{clips: [{sourceOffset: 1/48000}]}]},
  });
  expand();
  fireEvent.change(select, {target: {value: '0'}});
  expect(screen.queryByText('otio.apply')).toBeNull();
  fireEvent.change(select, {target: {value: '1'}});
  fireEvent.click(button('premiereInspector.reviewCuts'));
  await screen.findByText('premiereInspector.selected');
  expect(useProjectStore.getState()).toBe(initial);
  fireEvent.click(button('otio.apply'));
  expect(useProjectStore.getState().project.tracks[0].segments[0]).toMatchObject({
    name: 'Speech', startTime: 1, duration: 1, sourceOffset: 1/48000, sourceId: 's',
  });
  expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project).toBe(initial.project);
});

const portablePlan = {
  token: 'review-only-token', output: '/deliver/Studio', bytes: 960044,
  documents: ['edit.otio', 'edit.fcpxml', 'edit.aaf'],
  media: [{path: 'media/0001.wav', bytes: 960044, sha256: '1'.repeat(64)}],
};

async function startCollection() {
  render(<CutExchangeControls desktop/>);
  await review(dialogue, dialogue);
  fireEvent.click(button('otio.apply'));
  fireEvent.click(button('otio.portable'));
  fireEvent.change(screen.getByLabelText('otio.aafFolder'), {target: {value: 'Studio'}});
  expect(screen.getByText('otio.portableNotice')).toBeVisible();
  expect(screen.getByText('○ file:///Mic.wav')).toBeVisible();
  expect(button('otio.portablePreview')).toBeDisabled();
  open.mockResolvedValueOnce(['/Mic.wav']);
  fireEvent.click(button('otio.portablePick'));
  await waitFor(() => expect(button('otio.portablePreview')).toBeEnabled());
}

it('collects three formats from the same edit, selects repeated files once and saves only the approved token', async () => {
  await startCollection();
  const before = useProjectStore.getState();
  expect(screen.getByLabelText('otio.portableSchema')).toHaveValue('Clip.2');
  fireEvent.click(screen.getByLabelText('FCPXML 1.10'));
  fireEvent.click(screen.getByLabelText('AAF · PCM'));
  expect(screen.getByText('otio.portableAaf')).toBeVisible();
  open.mockResolvedValueOnce(['/other/Mic.wav']);
  fireEvent.click(button('otio.portablePick'));
  await screen.findByText('otio.aafSelection');
  open.mockResolvedValueOnce('/deliver');
  invoke.mockResolvedValueOnce(portablePlan);
  fireEvent.click(button('otio.portablePreview'));
  await screen.findByText('media/0001.wav');
  expect(screen.getByText('SHA-256 ' + '1'.repeat(64))).toBeVisible();
  expect(invoke).toHaveBeenCalledExactlyOnceWith('preview_portable', {
    requestId: expect.any(String), output: '/deliver/Studio', selected: ['/Mic.wav'],
    documents: {otio: expect.any(String), fcpxml: expect.any(String), aaf: expect.any(Object)},
  });
  const {documents} = invoke.mock.calls[0][1];
  expect(JSON.parse(documents.otio).tracks.children[0].children[0]).toMatchObject({
    OTIO_SCHEMA: 'Clip.2', media_references: {DEFAULT_MEDIA: {target_url:'file:///Mic.wav'}},
  });
  expect(documents.fcpxml).toContain('src="file:///Mic.wav"');
  expect(documents.aaf.tracks).toHaveLength(2);
  expect(documents.aaf.sources[0].url).toBe('file:///Mic.wav');
  invoke.mockResolvedValueOnce(undefined);
  fireEvent.click(button('otio.portableSave'));
  await screen.findByText('otio.aafSaved');
  expect(invoke).toHaveBeenLastCalledWith('export_portable', {token: portablePlan.token});
  expect(screen.queryByText('otio.portableSave')).toBeNull();
  fireEvent.click(button('otio.report'));
  const report = saveText.mock.calls[0][0];
  expect(report).not.toContain(portablePlan.token);
  expect(report).not.toContain('/Mic.wav');
  expect(JSON.parse(report)).toMatchObject({action:'collect', saved:true, media:portablePlan.media,
    warnings: expect.arrayContaining(['otio.portableNotice','otio.portableAaf'])});
  expect(useProjectStore.getState()).toBe(before);
});

it('invalidates the portable token on schema and destination changes and blocks empty choices', async () => {
  await startCollection();
  open.mockResolvedValueOnce('/deliver');
  invoke.mockResolvedValueOnce(portablePlan);
  fireEvent.click(button('otio.portablePreview'));
  await screen.findByText(portablePlan.output);
  invoke.mockResolvedValueOnce(true);
  fireEvent.change(screen.getByLabelText('otio.portableSchema'), {target:{value:'Clip.1'}});
  expect(invoke).toHaveBeenLastCalledWith('cancel_portable', {token:portablePlan.token});
  expect(screen.queryByText('otio.portableSave')).toBeNull();
  open.mockResolvedValueOnce('/deliver');
  invoke.mockResolvedValueOnce({...portablePlan,token:'another-token'});
  fireEvent.click(button('otio.portablePreview'));
  await screen.findByText(portablePlan.output);
  const {documents} = invoke.mock.calls[2][1];
  expect(Object.keys(documents)).toEqual(['otio']);
  expect(JSON.parse(documents.otio).tracks.children[0].children[0].OTIO_SCHEMA).toBe('Clip.1');
  invoke.mockResolvedValueOnce(true);
  fireEvent.change(screen.getByLabelText('otio.aafFolder'), {target:{value:'../x'}});
  expect(invoke).toHaveBeenLastCalledWith('cancel_portable', {token:'another-token'});
  expect(button('otio.portablePreview')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('otio.aafFolder'), {target:{value:'Studio'}});
  fireEvent.click(screen.getByLabelText('OTIO'));
  expect(screen.getByRole('alert')).toHaveTextContent('otio.portableChoose');
  expect(button('otio.portablePreview')).toBeDisabled();
});

it('rejects offline media and lets the user drop a format that cannot represent the edit', async () => {
  render(<CutExchangeControls desktop/>);
  await review(dialogue);
  fireEvent.click(button('otio.apply'));
  const source = useProjectStore.getState().sources.get('s')!;
  for (const filePath of [undefined, 'relative.wav', '//server/share/Mic.wav']) {
    act(() => useProjectStore.setState({sources:new Map([['s',{...source,filePath}]])}));
    fireEvent.click(button('otio.portable'));
    expect(screen.getByRole('alert')).toHaveTextContent('absolute local path');
    expect(button('otio.portablePreview')).toBeDisabled();
  }
  act(() => useProjectStore.setState({sources:new Map([['s',{...source,channels:6}]])}));
  fireEvent.click(button('otio.portable'));
  fireEvent.click(screen.getByLabelText('AAF · PCM'));
  expect(screen.getByRole('alert')).toHaveTextContent('otio.aafLinks');
  fireEvent.click(screen.getByLabelText('AAF · PCM'));
  expect(button('otio.portablePick')).toBeEnabled();
  expect(invoke).not.toHaveBeenCalled();
});

it('verifies and relinks a moved Windows package independently of the project and protects preview paths', async () => {
  const before = useProjectStore.getState();
  const {rerender} = render(<CutExchangeControls desktop={false}/>);
  expect(screen.queryByText('otio.portable')).toBeNull();
  expect(screen.queryByText('otio.relink')).toBeNull();
  rerender(<CutExchangeControls desktop/>);
  fireEvent.click(button('otio.relink'));
  const name = screen.getByLabelText('otio.aafFolder');
  expect(name).toHaveValue('Relinked');
  expect(screen.queryByText('otio.portablePick')).toBeNull();
  const root = 'D:\\März #1\\Studio';
  open.mockResolvedValueOnce(root).mockResolvedValueOnce(root);
  invoke.mockRejectedValueOnce('otio.relinkError');
  fireEvent.click(button('otio.relinkPreview'));
  await screen.findByText('otio.relinkError');
  expect(screen.queryByText('otio.relinkSave')).toBeNull();
  fireEvent.change(name, {target:{value:'New edits'}});
  const output = root + '\\New edits';
  invoke.mockResolvedValueOnce({...portablePlan,output});
  fireEvent.click(button('otio.relinkPreview'));
  await screen.findByText(output);
  expect(invoke).toHaveBeenLastCalledWith('preview_relink', {requestId: expect.any(String), root, output});
  invoke.mockResolvedValueOnce(undefined);
  fireEvent.click(button('otio.relinkSave'));
  await screen.findByText('otio.aafSaved');
  expect(invoke).toHaveBeenLastCalledWith('export_portable', {token:portablePlan.token});
  expect(useProjectStore.getState()).toBe(before);
});

it('cancels in-progress hashing and releases late approvals after project invalidation', async () => {
  await startCollection();
  open.mockResolvedValueOnce('/deliver');
  let finish!: (plan: object) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
  fireEvent.click(button('otio.portablePreview'));
  await screen.findByText('otio.portableChecking');
  const {requestId} = invoke.mock.calls[0][1];
  invoke.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  act(() => useProjectStore.setState({sources:new Map()}));
  expect(invoke).toHaveBeenLastCalledWith('cancel_portable', {token:requestId});
  await act(async () => finish(portablePlan));
  expect(invoke).toHaveBeenLastCalledWith('cancel_portable', {token:portablePlan.token});
  expect(screen.getByRole('alert')).toHaveTextContent('otio.stale');
  expect(screen.queryByText('otio.portableSave')).toBeNull();
});

it.each(['hash','publish'])('stops portable work during %s and waits for the native result before reporting', async phase => {
  await startCollection();
  open.mockResolvedValueOnce('/deliver');
  let stop!: (why: string) => void;
  if (phase === 'publish') invoke.mockResolvedValueOnce(portablePlan);
  invoke.mockImplementationOnce(() => new Promise((_, reject) => {stop = reject;}));
  fireEvent.click(button('otio.portablePreview'));
  if (phase === 'publish') {
    await screen.findByText('otio.portableSave');
    fireEvent.click(button('otio.portableSave'));
    expect(button('common.cancel')).toBeDisabled();
  }
  await screen.findByText('otio.portableStop');
  invoke.mockResolvedValueOnce(true);
  fireEvent.click(button('otio.portableStop'));
  const token = phase === 'hash' ? invoke.mock.calls[0][1].requestId : portablePlan.token;
  expect(invoke).toHaveBeenLastCalledWith('cancel_portable', {token});
  expect(screen.queryByText('otio.portableCancelled')).toBeNull();
  await act(async () => stop('otio.aafCancelled'));
  expect(screen.getByRole('alert')).toHaveTextContent('otio.portableCancelled');
  expect(screen.queryByText('otio.portableSave')).toBeNull();
  expect(button('otio.portablePreview')).toBeEnabled();
});

it('selects only the active audio for AAF alone, even after previously selecting a picture file', async () => {
  render(<CutExchangeControls desktop/>);
  await review(dialogue);
  fireEvent.click(button('otio.apply'));
  const {project} = useProjectStore.getState();
  act(() => useProjectStore.setState({project: {...project, video: {
    path: '/Cam #1.mov', duration: 2, session: {format: 'test', version: 1, tracks: []},
  }}}));
  fireEvent.click(button('otio.portable'));
  expect(screen.getByText('○ file:///Cam%20%231.mov')).toBeVisible();
  open.mockResolvedValueOnce(['/Cam #1.mov']);
  fireEvent.click(button('otio.portablePick'));
  await screen.findByText('✓ file:///Cam%20%231.mov');
  expect(button('otio.portablePreview')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('AAF · PCM'));
  fireEvent.click(screen.getByLabelText('OTIO'));
  expect(screen.queryByText('✓ file:///Cam%20%231.mov')).toBeNull();
  open.mockResolvedValueOnce(['/Mic.wav']).mockResolvedValueOnce('/deliver');
  fireEvent.click(button('otio.portablePick'));
  await waitFor(() => expect(button('otio.portablePreview')).toBeEnabled());
  invoke.mockResolvedValueOnce({...portablePlan, documents:['edit.aaf']});
  fireEvent.click(button('otio.portablePreview'));
  await screen.findByText(portablePlan.output);
  expect(invoke.mock.calls[0][1].selected).toEqual(['/Mic.wav']);
  expect(Object.keys(invoke.mock.calls[0][1].documents)).toEqual(['aaf']);
  invoke.mockRejectedValueOnce('otio.aafChanged');
  fireEvent.click(button('otio.portableSave'));
  await screen.findByText('otio.portableChanged');
  expect(screen.queryByText('otio.aafSaved')).toBeNull();
  expect(screen.queryByText('otio.portableSave')).toBeNull();
  expect(button('otio.portablePreview')).toBeEnabled();
});

it.each([true, false])('reviews exact editable levels, applies the selected mix option (%s) and undoes once', async keep => {
  const input = track('Audio', 'file:///Mic.wav');
  const automation = [{time: 0, value: 1, curve: 'step'}, {time: 1/48000, value: .8}];
  const mix = {volume: .25, automation};
  const audio = {gain: 0, fadeInDuration: .1, fadeOutDuration: .2, fadeInCurve: 'linear', fadeOutCurve: 'scurve'};
  Object.assign(input, {metadata: {crispaudio: {mix: {...mix, version: 1, placements: [[0, .01, 1]]}}}});
  Object.assign(input.children[0], {metadata: {crispaudio: {audio: {...audio, version: 1, sourceOffset: .01, duration: 1}}}});
  const before = useProjectStore.getState();
  render(<CutExchangeControls desktop/>);
  await review(input);
  const toggle = screen.getByRole('checkbox', {name: 'otio.keepLevels'});
  expect(toggle).toBeChecked();
  if (!keep) {
    fireEvent.click(toggle);
    expect(screen.getByText('otio.discardLevels')).toBeVisible();
  }
  saveText.mockResolvedValue(undefined);
  fireEvent.click(button('otio.report'));
  const report = JSON.parse(saveText.mock.calls[0][0]);
  expect(report.audioLevels).toMatchObject({enabled:keep, gains:1, fades:2, points:2, faders:1,
    tracks: [{name:'Audio 1', mix, clips:[{name:'Edit', audio}]}]});
  expect(report.warnings.includes('otio.discardLevels')).toBe(!keep);
  expect(useProjectStore.getState()).toBe(before);
  fireEvent.click(button('otio.apply'));
  const restored = useProjectStore.getState().project.tracks[0];
  expect(restored.volume).toBe(keep ? .25 : 1);
  expect(restored.automation ?? []).toEqual(keep ? automation : []);
  expect(restored.segments[0]).toMatchObject(keep ? audio : {gain:1, fadeInDuration:0, fadeOutDuration:0});
  expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project).toBe(before.project);
});

it('reviews each repeated camera choice, reports only selected cuts and undoes the flattened sound', async () => {
  saveText.mockResolvedValue(undefined);
  render(<CutExchangeControls desktop={false}/>);
  const placements = Array.from({length:4}, (_,i) =>
    `<ref-clip name="Take ${i+1}" ref="take" offset="${i}s" start="0s" duration="1s"/>`).join('');
  const xml = `<fcpxml version="1.10"><resources><format id="f" frameDuration="1/25s"/>
    <asset id="m" name="Mic" hasAudio="1" audioRate="48000" audioChannels="1" duration="10s">
     <media-rep src="file:///Mic.wav"/></asset>
    <asset id="v" name="Cam" hasVideo="1" format="f" duration="2s"><media-rep src="file:///Cam.mov"/></asset>
    <media id="angles"><multicam format="f" duration="2s">
     <mc-angle angleID="C1"><asset-clip ref="v" duration="2s"/></mc-angle>
     <mc-angle angleID="M1"><asset-clip ref="m" start="1/48000s" duration="2s"/></mc-angle>
    </multicam></media>
    <media id="take"><sequence format="f" duration="1s"><spine>
      <mc-clip name="Choice" ref="angles" start="1s" duration="1s">
        <mc-source angleID="C1" srcEnable="video"/><mc-source angleID="M1" srcEnable="audio"/>
      </mc-clip>
    </spine></sequence></media></resources>
    <project name="Four takes"><sequence format="f" duration="4s"><spine>${placements}</spine></sequence></project></fcpxml>`;
  fireEvent.change(document.querySelector('input[accept=".fcpxml"]')!,
    {target:{files:[{size:xml.length,text:async () => xml}]}});
  await screen.findByText('Four takes');
  fireEvent.click(screen.getByText('otio.sourceContainers'));
  expect(screen.getByText('1–6 / 8')).toBeInTheDocument();
  expect(button('otio.prevContainers')).toBeDisabled();
  fireEvent.click(button('otio.nextContainers'));
  expect(screen.getByText(/ref-clip.*Take 4/)).toBeInTheDocument();
  expect(button('otio.nextContainers')).toBeDisabled();
  fireEvent.click(button('otio.prevContainers'));
  fireEvent.click(screen.getByRole('checkbox', {name:'otio.audioOnly'}));
  fireEvent.click(button('otio.report'));
  const report = JSON.parse(saveText.mock.calls[0][0]);
  expect(report).toMatchObject({format:'fcpxml',audioOnly:true,missing:0,clips:4});
  const {containers, clips} = report.fcpxml;
  expect(containers).toHaveLength(8);
  expect(clips).toHaveLength(4);
  for (let i=0; i<4; i++) {
    const parent = containers[2*i], mc = containers[2*i+1];
    expect(parent).toMatchObject({kind:'ref-clip',name:'Take '+(i+1),startTime:i,duration:1});
    expect(mc).toMatchObject({kind:'mc-clip',parent:parent.id,videoAngle:'C1',audioAngle:'M1',sourceStart:1});
    expect(clips[i]).toMatchObject({containerId:mc.id,kind:'Audio',startTime:i,duration:1});
    expect(clips[i].sourceOffset).toBeCloseTo(1+1/48000,10);
  }
  fireEvent.click(button('otio.apply'));
  const tracks = useProjectStore.getState().project.tracks;
  expect(tracks.flatMap(t => t.segments)).toHaveLength(4);
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target:{value:'fcpxml'}});
  fireEvent.click(button('otio.saveFcpx'));
  expect(saveText.mock.calls[1][0]).toContain('start="48001/48000s"');
  expect(saveText.mock.calls[1][0]).not.toMatch(/<mc-clip|<ref-clip|Cam.mov/);
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project.tracks).toHaveLength(0);
});
it('reviews AAF levels, preserves them in Apply and resets approvals when switching to cuts only', async () => {
  const edit = {...aaf, tracks: [{...aaf.tracks[0], volume: .5,
    gainPoints: [{sample: 0, value: .25}, {sample: 321, value: 1}],
    clips: [{...aaf.tracks[0].clips[0], gain: 0, fadeIn: 5, fadeOut: 7}]}]};
  render(<CutExchangeControls desktop/>);
  open.mockResolvedValueOnce('/levels.aaf');
  invoke.mockResolvedValueOnce(edit);
  saveText.mockResolvedValue(undefined);
  fireEvent.click(button('otio.importAaf'));
  await screen.findByText('AAF import');
  expect(screen.getByLabelText('otio.keepLevels')).toBeChecked();
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[0][0]).audioLevels).toMatchObject({
    enabled: true, gains: 1, fades: 2, faders: 1, points: 2,
  });
  fireEvent.click(button('otio.apply'));
  expect(useProjectStore.getState().project.tracks[0]).toMatchObject({
    volume: .5, automation: [{time: 0, value: .25}, {time: 321/48000, value: 1}],
    segments: [{gain: 0, fadeInDuration: 5/48000, fadeOutDuration: 7/48000}],
  });
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target: {value: 'aaf'}});
  expect(screen.getByLabelText('otio.aafSeparate')).toBeChecked();
  fireEvent.click(button('otio.report'));
  expect(JSON.parse(saveText.mock.calls[1][0])).toMatchObject({aafLevels: 'separate', aaf: {tracks: edit.tracks}});
  open.mockResolvedValueOnce(['/Mic.wav']);
  fireEvent.click(button('otio.aafPick'));
  await waitFor(() => expect(button('otio.saveAaf')).toBeEnabled());
  fireEvent.click(screen.getByLabelText('otio.aafDry'));
  expect(button('otio.saveAaf')).toBeDisabled();
  expect(screen.getByText(/Silent passages may become audible/)).toBeVisible();
  fireEvent.click(button('otio.report'));
  const report = JSON.parse(saveText.mock.calls[2][0]);
  expect(report.aafLevels).toBe('dry');
  expect(report.aaf.tracks).toEqual(aaf.tracks);
  expect(useProjectStore.getState().project.tracks[0].segments[0].gain).toBe(0);
});

async function prepareSpeed() {
  const before = useProjectStore.getState();
  const original = before.sources.get('s')!;
  const buffer = new RecallBuffer({length: 96000, numberOfChannels: 1, sampleRate: 48000}) as unknown as AudioBuffer;
  before.loadProjectState(before.project, new Map([['s', {...original, duration: buffer.duration, buffer}]]));
  useProjectStore.temporal.getState().clear();
  const warped = track('Audio', 'file:///Mic.wav');
  Object.assign(warped.children[0], {effects: [{OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: .5}]});
  render(<CutExchangeControls desktop={false}/>);
  await review(warped);
  expect(button('otio.apply')).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', {name: 'otio.allowSpeed'}));
  expect(button('otio.apply')).toBeEnabled();
  return useProjectStore.getState();
}

it('requires speed review, offers unlinked WAVs, verifies native OTIO and undoes in one step', async () => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  try {
    const initial = await prepareSpeed();
    fireEvent.click(button('otio.apply'));
    await screen.findByText('otio.done');
    const {project, sources} = useProjectStore.getState();
    expect(sources.size).toBe(2);
    expect(project.tracks[0].segments[0].retime?.original.sourceId).toBe('s');
    fireEvent.click(button('delivery.reviewCuts'));
    expect(screen.getByText('otio.speedWavs')).toBeInTheDocument();
    expect(screen.getByText(/^Speed-.*wav$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', {name: 'otio.originalSpeed'}));
    expect(screen.queryByText('otio.speedWavs')).toBeNull();
    saveText.mockResolvedValue(undefined);
    fireEvent.click(await screen.findByRole('button', {name: 'delivery.saveCuts'}));
    const clip = JSON.parse(saveText.mock.calls[0][0]).tracks.children[0].children[0];
    expect(clip.effects[0]).toMatchObject({OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: .5});
    expect(clip.media_reference.target_url).toBe('file:///Mic.wav');
    expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
    act(() => useProjectStore.temporal.getState().undo());
    expect(useProjectStore.getState().project).toBe(initial.project);
    // Source buffers stay in the pool so the project-only history can redo the edit.
    expect(useProjectStore.getState().sources.get('s')).toBe(initial.sources.get('s'));
    act(() => useProjectStore.temporal.getState().redo());
    expect(useProjectStore.getState().project).toBe(project);
    expect(useProjectStore.getState().sources).toBe(sources);
  } finally {vi.unstubAllGlobals();}
});

it.each(['cancel', 'play'])('discards the entire staged speed render on %s', async reason => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  try {
    const initial = await prepareSpeed();
    fireEvent.click(button('otio.apply'));
    if (reason === 'cancel') fireEvent.click(button('common.cancel'));
    else act(() => {
      useProjectStore.setState({isPlaying: true});
      useProjectStore.setState({isPlaying: false});
    });
    await act(async () => {await new Promise(resolve => setTimeout(resolve, 15));});
    expect(useProjectStore.getState().project).toBe(initial.project);
    expect(useProjectStore.getState().sources).toBe(initial.sources);
    expect(screen.queryByText('otio.done')).toBeNull();
    expect(useProjectStore.temporal.getState().pastStates).toHaveLength(0);
  } finally {vi.unstubAllGlobals();}
});

async function packedEdit() {
  const {otiozZip} = await import('../../../src/lib/interchange/otiozZip');
  const {encodeAudioBufferToWav} = await import('../../../src/audio/utils/audioBufferUtils');
  const lane = track('Audio', 'media/0001.wav');
  lane.children[0].source_range = {OTIO_SCHEMA: 'TimeRange.1', start_time: rt(1), duration: rt(479)};
  const buffer = new RecallBuffer({length: 480, sampleRate: 48000, numberOfChannels: 2});
  buffer.getChannelData(1)[479] = -1.5;
  const text = new TextEncoder();
  return otiozZip([
    {name: 'version.txt', bytes: text.encode('1.0.0')},
    {name: 'content.otio', bytes: text.encode(timeline(lane))},
    {name: 'media/0001.wav', bytes: new Uint8Array(encodeAudioBufferToWav(buffer as unknown as AudioBuffer, 32, true))},
  ], new AbortController().signal);
}

const choosePacked = (file: object) =>
  fireEvent.change(document.querySelector('input[accept=".otioz"]')!, {target: {files: [file]}});

it.each([true, false])('stages a packed edit as one additive, undoable operation (desktop %s)', async desktop => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  try {
    const initial = useProjectStore.getState();
    const blob = await packedEdit();
    render(<CutExchangeControls desktop={desktop}/>);
    choosePacked(blob);
    await screen.findByText('media/0001.wav');
    expect(screen.queryByText('otio.clear')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(useProjectStore.getState()).toBe(initial);
    saveText.mockResolvedValue(undefined);
    fireEvent.click(button('otio.report'));
    expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({
      direction: 'import', format: 'OTIOZ', missing: 0, clips: 1,
      otioz: {bytes: blob.size, files: [{name: 'media/0001.wav', sampleRate: 48000, frames: 480, channels: 2, clips: 1}]},
    });
    fireEvent.click(button('common.cancel'));
    expect(useProjectStore.getState()).toBe(initial);
    choosePacked(blob);
    await screen.findByText('media/0001.wav');
    fireEvent.click(button('otio.apply'));
    const next = useProjectStore.getState();
    expect(next.sources.size).toBe(initial.sources.size + 1);
    const source = next.sources.get(next.project.tracks[0].segments[0].sourceId)!;
    expect(source.filePath).toBeUndefined();
    expect(source.buffer.getChannelData(1)[479]).toBe(-1.5);
    expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
    act(() => useProjectStore.temporal.getState().undo());
    expect(useProjectStore.getState().project).toBe(initial.project);
    act(() => useProjectStore.temporal.getState().redo());
    expect(useProjectStore.getState().project).toBe(next.project);
    expect(useProjectStore.getState().sources.get(source.id)).toBe(source);
  } finally {vi.unstubAllGlobals();}
});

it('reports progress, explains links and applies a large ZIP64 edit as one undoable change', async () => {
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('AudioBuffer', vi.fn());
  try {
    const {linkedArchive} = await import('../../fixtures/linkedArchive');
    const {file} = linkedArchive();
    const initial = useProjectStore.getState();
    render(<CutExchangeControls desktop={false}/>);
    choosePacked(file);
    expect(screen.getByRole('progressbar')).toBeVisible();
    fireEvent.click(button('common.cancel'));
    expect(screen.queryByRole('progressbar')).toBeNull();
    choosePacked(file);
    expect(await screen.findByText('otio.otiozStagedLinks', {}, {timeout: 12000})).toBeVisible();
    expect(screen.queryByText('otio.otiozStaged')).toBeNull();
    expect(useProjectStore.getState()).toBe(initial);
    fireEvent.click(button('otio.apply'));
    const {project, sources} = useProjectStore.getState();
    const [first, second, third] = project.tracks[0].segments;
    expect(first.sourceId).toBe(second.sourceId);
    expect(third.sourceId).not.toBe(first.sourceId);
    expect(sources.get(first.sourceId)?.regions?.wav.rf64).toBe(true);
    expect(AudioBuffer).not.toHaveBeenCalled();
    expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
    act(() => useProjectStore.temporal.getState().undo());
    expect(useProjectStore.getState().project).toBe(initial.project);
    act(() => useProjectStore.temporal.getState().redo());
    expect(useProjectStore.getState().sources.get(first.sourceId)).toBe(sources.get(first.sourceId));
  } finally {vi.unstubAllGlobals();}
}, 15000);

it.each(['cancel', 'play'])('ignores a late OTIOZ read after %s', async action => {
  const initial = useProjectStore.getState();
  const blob = await packedEdit();
  let resolve!: (input: ArrayBuffer) => void;
  const result = new Promise<ArrayBuffer>(done => {resolve = done;});
  render(<CutExchangeControls desktop={false}/>);
  const delayed = vi.fn((start: number, end: number) => ({
    arrayBuffer: async () => (await result).slice(start, end),
  }));
  choosePacked({size: blob.size, slice: delayed});
  expect(delayed).toHaveBeenCalledWith(blob.size - 22, blob.size);
  if (action === 'cancel') fireEvent.click(button('common.cancel'));
  else act(() => {
    useProjectStore.setState({isPlaying: true});
    useProjectStore.setState({isPlaying: false});
  });
  await act(async () => {resolve(await blob.arrayBuffer());});
  expect(screen.queryByText('otio.apply')).toBeNull();
  expect(screen.queryByText('media/0001.wav')).toBeNull();
  expect(useProjectStore.getState().sources).toBe(initial.sources);
  expect(useProjectStore.getState().project).toBe(initial.project);
  if (action === 'play') expect(screen.getByRole('alert')).toHaveTextContent('otio.stale');
});


it.each([true, false])('keeps linked OTIOZ approval specific to the desktop snapshot (desktop %s)', async desktop => {
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('crypto', webcrypto);
  try {
    const {encodeAudioBufferToWav} = await import('../../../src/audio/utils/audioBufferUtils');
    const {pcmPeaks} = await import('../../../src/lib/pcmPeaks');
    const {pcmRegions} = await import('../../../src/lib/pcmRegions');
    const {inspectPcmWav} = await import('../../../src/lib/pcmWav');
    const {fileAudioSource} = await import('../../../src/lib/timelineSource');
    const {state, clip, source} = recallFixture();
    const signal = new AbortController().signal;
    const file = new Blob([encodeAudioBufferToWav(source.buffer!, 32, true)]);
    const wav = await inspectPcmWav(file, signal);
    const peaks = await pcmPeaks(wav, signal, undefined, true);
    const link = {...fileAudioSource('Take.wav', pcmRegions(wav), peaks), id: source.id};
    const tracks = [{...state.project.tracks[0], muted: true, segments: [{...clip, sourceEdit: undefined}]}];
    useProjectStore.getState().loadProjectState({...state.project, tracks}, new Map([[source.id, link]]));
    const read = vi.spyOn(wav, 'readBlock');
    render(<CutExchangeControls desktop={desktop}/>);
    fireEvent.click(button('delivery.reviewCuts'));
    fireEvent.change(screen.getByRole('combobox'), {target: {value: 'otioz1'}});
    if (desktop) {
      expect(screen.getByText(/otio.otiozLinked/)).toHaveTextContent('RIFF');
      expect(screen.getByText('otio.otiozPrivacy')).toBeInTheDocument();
      expect(button('otio.otiozSave')).toBeDisabled();
      fireEvent.click(screen.getByRole('checkbox', {name: 'otio.otiozConfirm'}));
      expect(button('otio.otiozSave')).toBeEnabled();
      fireEvent.change(screen.getByRole('combobox'), {target: {value: 'otioz2'}});
      expect(button('otio.otiozSave')).toBeDisabled();
      expect(screen.getByRole('checkbox', {name: 'otio.otiozConfirm'})).not.toBeChecked();
      saveText.mockResolvedValue(undefined);
      fireEvent.click(button('otio.report'));
      expect(JSON.parse(saveText.mock.calls[0][0]).otioz).toMatchObject({
        fullRecordings: true, zip64: false, files: [{source: 'Take.wav', linked: true, size: file.size}],
      });
    } else {
      expect(screen.getByRole('alert')).toHaveTextContent('otio.otiozLinkedDesktop');
      expect(screen.queryByText('otio.otiozConfirm')).toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
    expect(saveNative).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  } finally {vi.unstubAllGlobals();}
});

it('requires a new full-recording approval for selective OTIOZ and reports the affected PCM only', () => {
  const {state, clip} = recallFixture(48000, 1);
  clip.effects = [{type: 'delay', enabled: true, params: {time: .125, mix: .5, feedback: 0}}];
  const tracks = [{...state.project.tracks[0], segments: [clip]}];
  useProjectStore.getState().loadProjectState({...state.project, tracks}, state.sources);
  const before = useProjectStore.getState();
  saveText.mockResolvedValue(undefined);
  render(<CutExchangeControls desktop={false}/>);
  fireEvent.click(button('delivery.reviewCuts'));
  expect(screen.getByText(/Effects · delay/)).toHaveTextContent('otio.processing.omitted');
  expect(screen.queryByText('otio.selective')).toBeNull();
  fireEvent.change(screen.getByRole('combobox'), {target: {value: 'otioz2'}});
  const select = () => screen.getByRole('checkbox', {name: 'otio.selective'});
  const confirm = () => screen.getByRole('checkbox', {name: 'otio.otiozConfirm'});
  expect(select()).not.toBeChecked();
  fireEvent.click(confirm());
  expect(button('otio.otiozSave')).toBeEnabled();
  fireEvent.click(select());
  expect(select()).toBeChecked();
  expect(confirm()).not.toBeChecked();
  expect(button('otio.otiozSave')).toBeDisabled();
  expect(screen.getByText(/otio.render.clip/)).toBeVisible();
  fireEvent.click(button('otio.report'));
  const report = JSON.parse(saveText.mock.calls[0][0]);
  expect(report.audioProcessing.renders.items).toMatchObject([{mode: 'clip', file: 'media/0002.wav',
    inputs: [{track: 1, clips: [{file: 'media/0001.wav'}]}]}]);
  expect(report.otioz.files).toHaveLength(2);
  expect(report.otioz.files[1].rendered).toBe(true);
  expect(saveText.mock.calls[0][0]).not.toMatch(/fixture|saved-base|vst3|file:/i);
  fireEvent.click(confirm());
  fireEvent.click(select());
  expect(confirm()).not.toBeChecked();
  expect(screen.queryByText(/otio.render.clip/)).toBeNull();
  expect(useProjectStore.getState()).toBe(before);
  expect(invoke).not.toHaveBeenCalled();
});

function selectiveFolder(desktop = true, startTime = 2, keyed = false) {
  const {state, clip, source} = recallFixture(48000, 1);
  Object.assign(clip, {startTime, sourceOffset: .02, duration: .04, fadeInCurve: 'scurve'});
  source.buffer!.getChannelData(0).fill(.25);
  const tracks = [{...state.project.tracks[0], segments: [clip]}];
  if (keyed) tracks[0].automation = [{time: 2, value: .5, curve: 'step'}, {time: 2.02, value: .75}];
  useProjectStore.getState().loadProjectState({...state.project, frameRate: 50, name: 'Radio', tracks}, state.sources);
  const before = useProjectStore.getState();
  render(<CutExchangeControls desktop={desktop}/>);
  fireEvent.click(button('delivery.reviewCuts'));
  return before;
}

const selectFormat = (value: string) => fireEvent.change(screen.getByRole('combobox'), {target: {value}});
const optIn = () => fireEvent.click(screen.getByRole('checkbox', {name: 'otio.selective'}));
const includeRecordings = () => screen.getByRole('checkbox', {name: 'otio.otiozConfirm'});

it.each([
  ['Clip.1', 'otio', 'otio'], ['Clip.2', 'otio', 'otio'], ['fcpxml', 'fcpxml', 'fcpxml'], ['xmeml', 'xmeml', 'xml'],
])('reviews both %s edits and saves only the approved shared WAVs', async (schema, format, extension) => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  try {
    const before = selectiveFolder();
    selectFormat(schema);
    expect(screen.getByText('otio.portableRenderNote')).toBeVisible();
    optIn();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('otio.portableRenderPrivacy')).toBeVisible();
    expect(screen.getByText(format === 'otio' ? 'otio.portableRenderOtio' : 'otio.portableRenderXml')).toBeVisible();
    expect(screen.getByText(/otio.render.clip/)).toBeVisible();
    expect(screen.getByText(/otio.aafRenderHandles/)).toHaveTextContent('Originals.' + extension);
    expect(screen.queryByText(/^(delivery.saveCuts|otio.saveXml|otio.saveFcpx)$/)).toBeNull();
    expect(button('otio.portableRenderSave')).toBeDisabled();
    saveText.mockResolvedValue(undefined);
    fireEvent.click(button('otio.report'));
    const report = JSON.parse(saveText.mock.calls[0][0]);
    expect(saveText.mock.calls[0][0]).not.toMatch(/fixture|saved-base|vst3|file:|__CrispAudio_Package__/i);
    expect(report.portableDelivery).toMatchObject({
      timeline: 'Timeline.' + extension, originals: 'Originals.' + extension, originalTracks: 1,
      history: 'processing.json', sampleFormat: 'pcm32', fullRecordings: true,
      references: format === 'otio' ? 'relative' : 'absolute',
      handles: [{head: 960, duration: 1920, tail: 1920}], files: [{name: 'media/0001.wav'}, {rendered: true}],
    });
    expect(report.audioProcessing.renders.items).toMatchObject([{file: 'media/0002.wav', mode: 'clip'}]);
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(includeRecordings());
    open.mockResolvedValueOnce('/delivery');
    invoke.mockResolvedValue('stage');
    fireEvent.click(button('otio.portableRenderSave'));
    await screen.findByText('otio.aafSaved');
    expect(invoke.mock.calls[0]).toEqual(['begin_selective_portable', {
      output: '/delivery/Radio-' + format.toUpperCase(), format,
      timeline: expect.stringContaining('media/0002.wav'), originals: expect.stringContaining('media/0001.wav'),
      history: JSON.stringify(report.audioProcessing.renders),
      waves: [{rate: 48000, channels: 1, frames: 4800}, {rate: 48000, channels: 1, frames: 1920}],
    }]);
    for (const i of [1, 2]) {
      const [cmd, bytes, options] = invoke.mock.calls[i];
      expect(cmd).toBe('write_selective_aaf');
      expect(bytes.byteLength).toBe(report.portableDelivery.files[i - 1].size);
      expect(options.headers).toEqual({'x-token': 'stage', 'x-file': String(i), 'x-offset': '0'});
    }
    expect(invoke).toHaveBeenLastCalledWith('finish_selective_aaf', {token: 'stage'});
    expect(useProjectStore.getState()).toBe(before);
  } finally {vi.unstubAllGlobals();}
});

it.each(['fcpxml', 'xmeml'])('requires fresh approval when changing the %s gain mode', schema => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  try {
    const before = selectiveFolder(true, 2, true);
    selectFormat(schema);
    optIn();
    const gain = () => screen.getByRole('checkbox', {name: 'otio.editableXmlGain'});
    expect(gain()).not.toBeChecked();
    expect(screen.getByText(/otio.render.track/)).toBeVisible();
    fireEvent.click(includeRecordings());
    fireEvent.click(gain());
    expect(gain()).toBeChecked();
    expect(includeRecordings()).not.toBeChecked();
    expect(button('otio.portableRenderSave')).toBeDisabled();
    expect(screen.getByText('otio.portableEditableXml')).toBeVisible();
    expect(screen.queryByText(/otio.render.track/)).toBeNull();
    saveText.mockResolvedValue(undefined);
    fireEvent.click(button('otio.report'));
    const report = JSON.parse(saveText.mock.calls[0][0]);
    expect(report.portableDelivery.xmlGain).toBe('editable');
    expect(report.audioProcessing.renders.gainAutomation).toMatchObject([
      {track: 1, keyframes: 4, splits: schema === 'fcpxml' ? 0 : 1},
    ]);
    fireEvent.click(includeRecordings());
    fireEvent.click(gain());
    expect(includeRecordings()).not.toBeChecked();
    expect(screen.getByText(/otio.render.track/)).toBeVisible();
    selectFormat('Clip.1');
    optIn();
    expect(screen.queryByText('otio.editableXmlGain')).toBeNull();
    expect(useProjectStore.getState()).toBe(before);
    expect(invoke).not.toHaveBeenCalled();
  } finally {vi.unstubAllGlobals();}
});

it('keeps the ordinary loose exports on the web, reserving folder publication for desktop', () => {
  selectiveFolder(false);
  for (const format of ['Clip.1', 'Clip.2', 'fcpxml', 'xmeml']) {
    selectFormat(format);
    expect(screen.queryByText('otio.selective')).toBeNull();
    expect(screen.queryByText('otio.portableRenderSave')).toBeNull();
  }
  expect(invoke).not.toHaveBeenCalled();
});

it('requires new consent after changing format and revokes a pending portable reservation after edits', async () => {
  selectiveFolder();
  optIn();
  fireEvent.click(includeRecordings());
  expect(button('otio.portableRenderSave')).toBeEnabled();
  selectFormat('fcpxml');
  optIn();
  expect(includeRecordings()).not.toBeChecked();
  expect(button('otio.portableRenderSave')).toBeDisabled();
  fireEvent.click(includeRecordings());
  open.mockResolvedValueOnce('/delivery');
  const gate = Promise.withResolvers<string>();
  invoke.mockImplementation(async cmd => cmd === 'begin_selective_portable' ? gate.promise : undefined);
  fireEvent.click(button('otio.portableRenderSave'));
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  act(() => useProjectStore.setState(s => ({project: {...s.project, name: 'Changed'}})));
  await act(async () => gate.resolve('old'));
  expect(invoke.mock.calls.slice(1)).toEqual([['cancel_selective_aaf', {token: 'old'}]]);
  expect(screen.getByRole('alert')).toHaveTextContent('otio.stale');
  expect(screen.queryByText('otio.aafSaved')).toBeNull();
  expect(screen.queryByText('otio.portableRenderSave')).toBeNull();
});

it('keeps the format selector available after an off-grid xmeml render', () => {
  selectiveFolder(true, 2.001);
  selectFormat('xmeml');
  optIn();
  expect(screen.getByRole('alert')).toHaveTextContent('otio.portableGrid');
  expect(screen.queryByText('otio.portableRenderSave')).toBeNull();
  selectFormat('Clip.2');
  optIn();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('otio.portableRenderSave')).toBeDisabled();
  expect(invoke).not.toHaveBeenCalled();
});

function selectiveDesktop() {
  const {state, clip, source} = recallFixture(48000, 1);
  clip.fadeInCurve = 'scurve';
  source.buffer!.getChannelData(0).fill(.25);
  const tracks = [{...state.project.tracks[0], volume: .8, segments: [clip]}];
  useProjectStore.getState().loadProjectState({...state.project, name: 'Radio', tracks}, state.sources);
  const before = useProjectStore.getState();
  render(<CutExchangeControls desktop/>);
  fireEvent.click(button('delivery.reviewCuts'));
  fireEvent.change(screen.getByRole('combobox'), {target: {value: 'aaf'}});
  expect(screen.getByRole('alert')).toHaveTextContent('otio.aafFadeShape');
  fireEvent.click(screen.getByRole('checkbox', {name: 'otio.selective'}));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText('otio.aafPick')).toBeNull();
  expect(screen.getByText('otio.aafRenderPrivacy')).toBeVisible();
  expect(screen.getByText(/otio.render.clip/)).toBeVisible();
  expect(button('otio.aafRenderSave')).toBeDisabled();
  expect(invoke).not.toHaveBeenCalled();
  return before;
}

it('reviews both AAFs, resets disclosure when levels change, then writes numbered binary WAVs', async () => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  try {
    const before = selectiveDesktop();
    const approve = () => screen.getByRole('checkbox', {name: 'otio.otiozConfirm'});
    fireEvent.click(approve());
    fireEvent.click(screen.getByRole('radio', {name: 'otio.aafCombined'}));
    expect(approve()).not.toBeChecked();
    expect(button('otio.aafRenderSave')).toBeDisabled();
    fireEvent.click(approve());
    fireEvent.change(screen.getByLabelText('otio.aafFolder'), {target: {value: '../unsafe'}});
    expect(button('otio.aafRenderSave')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('otio.aafFolder'), {target: {value: 'Show'}});
    saveText.mockResolvedValue(undefined);
    fireEvent.click(button('otio.report'));
    const report = JSON.parse(saveText.mock.calls[0][0]);
    expect(report).toMatchObject({format: 'Selective PCM AAF', aafLevels: 'combined',
      aafDelivery: {sampleFormat: 'pcm32', fullRecordings: true, history: 'processing.json',
        originals: {sources: [{url: 'media/0001.wav', frames: 4800}]}},
      aaf: {sources: [{url: 'media/0002.wav', frames: 2400}]}});
    expect(saveText.mock.calls[0][0]).not.toMatch(/fixture|saved-base|vst3|file:/i);
    open.mockResolvedValueOnce('/delivery');
    invoke.mockResolvedValue('stage');
    fireEvent.click(button('otio.aafRenderSave'));
    await screen.findByText('otio.aafSaved');
    expect(invoke.mock.calls[0]).toEqual(['begin_selective_aaf', {output: '/delivery/Show',
      edit: report.aaf, originals: report.aafDelivery.originals, history: JSON.stringify(report.audioProcessing.renders)}]);
    for (const i of [1, 2]) {
      const [cmd, bytes, options] = invoke.mock.calls[i];
      expect(cmd).toBe('write_selective_aaf');
      expect(bytes.byteLength).toBe(44 + (i === 1 ? 4800 : 2400) * 4);
      expect(options.headers).toEqual({'x-token': 'stage', 'x-file': String(i), 'x-offset': '0'});
    }
    expect(invoke).toHaveBeenLastCalledWith('finish_selective_aaf', {token: 'stage'});
    expect(useProjectStore.getState()).toBe(before);
    fireEvent.click(screen.getByRole('radio', {name: 'otio.aafDry'}));
    expect(screen.queryByText('otio.selective')).toBeNull();
    expect(button('otio.aafPick')).toBeVisible();
  } finally {vi.unstubAllGlobals();}
});

it.each([true, false])('waits for native verification to resolve a late cancellation (published %s)', async published => {
  vi.stubGlobal('AudioBuffer', RecallBuffer);
  try {
    selectiveDesktop();
    fireEvent.click(screen.getByRole('checkbox', {name: 'otio.otiozConfirm'}));
    open.mockResolvedValueOnce('/delivery');
    const gate = Promise.withResolvers<void>();
    invoke.mockImplementation(async cmd => cmd === 'finish_selective_aaf' ? gate.promise : 'ticket');
    fireEvent.click(button('otio.aafRenderSave'));
    await screen.findByText('otio.aafStop');
    expect(button('common.cancel')).toBeDisabled();
    fireEvent.click(button('otio.aafStop'));
    expect(button('otio.aafStopping')).toBeDisabled();
    expect(invoke).toHaveBeenLastCalledWith('cancel_selective_aaf', {token: 'ticket'});
    expect(screen.queryByText('otio.aafSaved')).toBeNull();
    expect(screen.queryByText('otio.aafCancelled')).toBeNull();
    await act(async () => published ? gate.resolve() : gate.reject('otio.aafCancelled'));
    expect(screen.getByText(published ? 'otio.aafSaved' : 'otio.aafCancelled')).toBeVisible();
    expect(button('otio.aafRenderSave')).toBeEnabled();
  } finally {vi.unstubAllGlobals();}
});

async function extractedReview(edit: ReturnType<typeof extractedAaf>['edit']) {
  open.mockResolvedValueOnce('/incoming/Radio.aaf').mockResolvedValueOnce('/out');
  invoke.mockResolvedValueOnce(edit);
  render(<CutExchangeControls desktop/>);
  fireEvent.click(button('otio.importEmbeddedAaf'));
  await screen.findByText('otio.aafExtract');
  fireEvent.click(button('otio.aafExtract'));
  await screen.findByText('Radio');
  expect(button('otio.apply')).toBeDisabled();
  return (files: File[]) => fireEvent.change(document.querySelector('input[multiple][accept=".wav"]')!, {target: {files}});
}

it('links verified extractions only on Apply, clearing old assignments on a failed replacement', async () => {
  vi.stubGlobal('crypto', webcrypto);
  try {
    const {edit, files} = extractedAaf(2, 5000);
    const before = useProjectStore.getState();
    const chooseFiles = await extractedReview(edit);
    expect(button('otio.aafBatch')).toBeVisible();
    expect(button('otio.aafLinkBatch')).toBeVisible();
    chooseFiles(files.toReversed());
    await screen.findByText('otio.aafLinkReady');
    expect(button('otio.apply')).toBeEnabled();
    expect(screen.queryByText('otio.aafBatch')).toBeNull();
    chooseFiles([files[0], files[0]]);
    await screen.findByText('otio.aafLinkError');
    expect(screen.queryByText('otio.aafLinkReady')).toBeNull();
    expect(button('otio.apply')).toBeDisabled();
    expect(useProjectStore.getState()).toBe(before);
    chooseFiles(files);
    await screen.findByText('otio.aafLinkReady');
    saveText.mockResolvedValue(undefined);
    fireEvent.click(button('otio.report'));
    expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({verifiedAafLinks: true, missing: 0});
    fireEvent.click(button('otio.apply'));
    expect(screen.getByText('otio.done')).toBeVisible();
    const {project, sources} = useProjectStore.getState();
    for (const [i, t] of project.tracks.entries()) {
      const src = sources.get(t.segments[0].sourceId);
      expect(src?.regions?.wav).toMatchObject({frames: 5000, fileName: files[i].name});
      expect(src?.buffer).toBeUndefined();
      expect(t.segments[0].sourceOffset).toBe(1 / edit.sources[i].rate);
    }
    expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
    act(() => useProjectStore.temporal.getState().undo());
    expect(useProjectStore.getState().project).toBe(before.project);
    act(() => useProjectStore.temporal.getState().redo());
    expect(useProjectStore.getState().project).toBe(project);
    expect(useProjectStore.getState().sources).toBe(sources);
  } finally {vi.unstubAllGlobals();}
});

it.each([48000, 384000])('avoids whole-file loading for large extracted batches at %d Hz', async rate => {
  const {edit} = extractedAaf(1, 480);
  edit.sources[0].rate = edit.tracks[0].rate = rate;
  edit.sources[0].frames = edit.pcmLinks![0].frames = 2 ** 30;
  await extractedReview(edit);
  expect(screen.getByText('otio.aafLinkLarge')).toBeVisible();
  expect(screen.queryByText('otio.aafBatch')).toBeNull();
  expect(screen.queryByText('otio.locate')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  if (rate <= 192000) expect(button('otio.aafLinkBatch')).toBeVisible();
  else {
    expect(screen.queryByText('otio.aafLinkBatch')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('otio.aafLinkUnsupported');
  }
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('does not stage a late extracted WAV scan after a project change', async () => {
  vi.stubGlobal('crypto', webcrypto);
  try {
    const {edit, files} = extractedAaf(1, 480);
    const chooseFiles = await extractedReview(edit);
    const wait = Promise.withResolvers<ArrayBuffer>();
    vi.spyOn(files[0], 'slice').mockReturnValueOnce({arrayBuffer: () => wait.promise} as Blob);
    chooseFiles(files);
    expect(screen.getByText(/otio.aafLinkChecking/)).toBeVisible();
    act(() => useProjectStore.setState({isPlaying: true}));
    await act(async () => wait.resolve(new ArrayBuffer(12)));
    expect(screen.getByText('otio.stale')).toBeVisible();
    expect(screen.queryByText('otio.aafLinkReady')).toBeNull();
    expect(screen.queryByText('otio.apply')).toBeNull();
    act(() => useProjectStore.setState({isPlaying: false}));
  } finally {vi.unstubAllGlobals();}
});

it('reselects a renamed PCM take once for two reel clocks, verifies on Save and retires a failed approval', async () => {
  vi.stubGlobal('crypto', webcrypto);
  try {
    const {edit, files} = extractedAaf(1, 5000);
    const chooseFiles = await extractedReview(edit);
    chooseFiles(files);
    await screen.findByText('otio.aafLinkReady');
    fireEvent.click(button('otio.apply'));
    const {project, sources} = useProjectStore.getState();
    const [track] = project.tracks, [segment] = track.segments;
    const alias = {...segment, id: 'second', startTime: 1,
      sourceClock: {sourceId: segment.sourceId, sourceRate: 25, sourceStart: 3600, reel: 'Alt'}};
    act(() => useProjectStore.setState({project: {...project, duration: 2,
      tracks: [{...track, segments: [segment, alias]}]}}));
    fireEvent.click(button('delivery.reviewCuts'));
    fireEvent.change(screen.getByRole('combobox'), {target: {value: 'aaf'}});
    expect(screen.getByLabelText('otio.aafEmbed')).toBeChecked();
    expect(screen.getByLabelText('otio.aafLink')).toBeDisabled();
    expect(screen.getByLabelText('otio.aafTrim')).toBeDisabled();
    expect(button('otio.aafPreview')).toBeDisabled();
    fireEvent.click(button('otio.report'));
    expect(JSON.parse(saveText.mock.calls[0][0])).toMatchObject({format: 'Embedded PCM AAF',
      aafDelivery: {embedded: true, handles: 0, channels: 'keep'}, warnings: expect.arrayContaining(['otio.aafReselectNotice'])});
    open.mockResolvedValueOnce('/take #2.rf64').mockResolvedValueOnce('/dest');
    fireEvent.click(button('otio.aafReselect'));
    await waitFor(() => expect(button('otio.aafPreview')).toBeEnabled());
    invoke.mockResolvedValueOnce({...plan, embedded: true, copiedWavBytes: 0});
    fireEvent.click(button('otio.aafPreview'));
    await screen.findByText('otio.aafEmbedEstimate');
    const [command, input] = invoke.mock.calls.at(-1)!;
    expect(command).toBe('preview_aaf_package');
    const hash = {bits: 16, sha256: edit.pcmLinks![0].sha256};
    expect(input).toMatchObject({identities: [hash, hash], embedded: true, selected: ['/take #2.rf64']});
    expect(input.edit.sources).toHaveLength(2);
    for (const original of input.edit.sources) {
      expect(original.url).toBe('file:///take%20%232.rf64');
      expect(original.pcmLink).toBeUndefined();
    }
    expect(input.edit.sources[1].reel).toBe('Alt');
    invoke.mockRejectedValueOnce('otio.aafIdentity');
    fireEvent.click(button('otio.aafPublishEmbedded'));
    await screen.findByText('otio.aafIdentity');
    expect(screen.queryByText('otio.aafPublishEmbedded')).toBeNull();
    expect(screen.queryByText('otio.aafSaved')).toBeNull();
    expect(sources.get(segment.sourceId)?.filePath).toBeUndefined();
    fireEvent.click(button('otio.report'));
    expect(saveText.mock.calls.at(-1)![0]).not.toMatch(/take.*rf64|private-token/);
  } finally {vi.unstubAllGlobals();}
});

it('keeps identities in source order when a path-based RF64 take is picked before a verified WAV', async () => {
  vi.stubGlobal('crypto', webcrypto);
  try {
    const {edit, files} = extractedAaf(1, 5000);
    const chooseFiles = await extractedReview(edit);
    chooseFiles(files);
    await screen.findByText('otio.aafLinkReady');
    fireEvent.click(button('otio.apply'));
    const {project, sources} = useProjectStore.getState();
    const [track] = project.tracks, [first] = track.segments;
    const second = {...first, sourceId: 's', id: 'field', startTime: 1};
    const updated = new Map(sources);
    updated.set('s', {...updated.get('s')!, filePath: '/Field.rf64'});
    act(() => useProjectStore.setState({sources: updated, project: {...project, duration: 2,
      tracks: [{...track, segments: [first, second]}]}}));
    fireEvent.click(button('delivery.reviewCuts'));
    fireEvent.change(screen.getByRole('combobox'), {target: {value: 'aaf'}});
    open.mockResolvedValueOnce(['/Field.rf64']).mockResolvedValueOnce('/Mic.wave').mockResolvedValueOnce('/dest');
    fireEvent.click(button('otio.aafPick'));
    await waitFor(() => expect(button('otio.aafReselect')).toBeEnabled());
    expect(open.mock.calls.at(-1)![0].filters[0].extensions).toContain('rf64');
    expect(button('otio.aafPreview')).toBeDisabled();
    fireEvent.click(button('otio.aafReselect'));
    await waitFor(() => expect(button('otio.aafPreview')).toBeEnabled());
    expect(open.mock.calls.at(-1)![0].filters[0].extensions).toEqual(expect.arrayContaining(['wav', 'wave', 'bwf', 'rf64']));
    invoke.mockResolvedValueOnce({...plan, embedded: true, copiedWavBytes: 0});
    fireEvent.click(button('otio.aafPreview'));
    await screen.findByText('otio.aafEmbedEstimate');
    expect(invoke).toHaveBeenLastCalledWith('preview_aaf_package', expect.objectContaining({
      embedded: true, selected: ['/Field.rf64', '/Mic.wave'],
      identities: [{bits: 16, sha256: edit.pcmLinks![0].sha256}, null],
      edit: expect.objectContaining({sources: [
        expect.objectContaining({url: 'file:///Mic.wave'}),
        expect.objectContaining({url: 'file:///Field.rf64'}),
      ]}),
    }));
    // A replacement revokes the approval even if the PCM might match.
    open.mockResolvedValueOnce('/Mic.bwf');
    invoke.mockResolvedValueOnce(true);
    fireEvent.click(button('otio.aafReselect'));
    await screen.findByText('/Mic.bwf');
    expect(invoke).toHaveBeenLastCalledWith('cancel_aaf_package', {token: plan.token});
    expect(screen.queryByText('otio.aafPublishEmbedded')).toBeNull();
  } finally {vi.unstubAllGlobals();}
});

it('adds picture and captions in one Undo step and resets text sharing after a format change', async () => {
  const before = useProjectStore.getState().project;
  const xml = `<fcpxml version="1.10"><resources><format id="f" frameDuration="1/25s"/>
    <asset id="v" name="Film" hasVideo="1" duration="2s">
      <media-rep src="file:///Camera.mov"/></asset></resources>
    <project name="Subtitles"><sequence format="f" duration="2s"><spine>
      <asset-clip ref="v" duration="2s"><caption lane="1" offset="1s" duration="1/25s">
        <text>Private line</text></caption></asset-clip>
    </spine></sequence></project></fcpxml>`;
  open.mockResolvedValueOnce('/picked.mov');
  invoke.mockResolvedValueOnce({duration: 2, channels: 0, has_video: true, sample_rate: 48000});
  saveText.mockResolvedValue(undefined);
  render(<CutExchangeControls desktop/>);
  fireEvent.change(document.querySelector('input[accept=".fcpxml"]')!, {target: {files: [
    {size: xml.length, text: async () => xml},
  ]}});
  await screen.findByText('Subtitles');
  expect(screen.getByLabelText('otio.keepCaptions')).toBeChecked();
  fireEvent.click(screen.getByRole('button', {name: /otio.locate/}));
  await screen.findByText('/picked.mov');
  fireEvent.click(button('otio.apply'));
  const imported = useProjectStore.getState().project;
  expect(imported.video?.captions?.cues[0]).toMatchObject({start: 1, end: 1.04, text: 'Private line'});
  expect(useProjectStore.temporal.getState().pastStates).toHaveLength(1);
  act(() => useProjectStore.temporal.getState().undo());
  expect(useProjectStore.getState().project).toBe(before);
  act(() => useProjectStore.temporal.getState().redo());
  expect(useProjectStore.getState().project).toBe(imported);

  fireEvent.click(button('delivery.reviewCuts'));
  selectFormat('fcpxml');
  fireEvent.click(screen.getByLabelText('otio.includeCaptions'));
  fireEvent.click(button('otio.saveFcpx'));
  expect(saveText.mock.calls[0][0]).toContain('<text>Private line</text>');
  selectFormat('Clip.1');
  expect(screen.queryByLabelText('otio.includeCaptions')).toBeNull();
  selectFormat('fcpxml');
  expect(screen.getByLabelText('otio.includeCaptions')).not.toBeChecked();
  fireEvent.click(button('otio.saveFcpx'));
  expect(saveText.mock.calls[1][0]).not.toContain('Private line');
});

it('requires a fresh role decision, saves one snapshot and never lists private text or role names in reports', async () => {
  const clip = `<asset-clip ref="v" duration="2s">
    <caption lane="1" role="Original.de" duration="1s"><text>Privat</text></caption>
    <caption lane="2" role="Translation.en" duration="2s"><text>Selected &amp; safe</text></caption>
  </asset-clip>`;
  const xml = `<fcpxml version="1.10"><resources><format id="f" frameDuration="1/25s"/>
    <asset id="v" name="Film" hasVideo="1" duration="2s">
    <media-rep src="file:///Camera.mov"/></asset></resources>
    ${['First', 'Second'].map(name => `<project name="${name}"><sequence format="f" duration="2s">
      <spine>${clip}</spine></sequence></project>`).join('')}</fcpxml>`;
  open.mockResolvedValue('/picked.mov');
  invoke.mockResolvedValue({duration: 2, channels: 0, has_video: true, sample_rate: 48000});
  saveText.mockResolvedValue(undefined);
  render(<CutExchangeControls desktop/>);
  fireEvent.change(document.querySelector('input[accept=".fcpxml"]')!, {target: {files: [
    {size: xml.length, text: async () => xml},
  ]}});
  const sequence = await screen.findByRole('combobox');
  const role = () => screen.getByRole('combobox', {name: 'otio.captionRole'});
  for (const index of ['0', '1']) {
    fireEvent.change(sequence, {target: {value: index}});
    fireEvent.click(screen.getByRole('button', {name: /otio.locate/}));
    await screen.findByText('/picked.mov');
    expect(role()).toHaveValue('');
    expect(button('otio.apply')).toBeDisabled();
    fireEvent.change(role(), {target: {value: 'skip'}});
    expect(button('otio.apply')).toBeEnabled();
    fireEvent.change(role(), {target: {value: '0'}});
    expect(button('otio.apply')).toBeEnabled();
  }
  fireEvent.change(role(), {target: {value: '1'}});
  fireEvent.click(button('otio.report'));
  const report = saveText.mock.calls[0][0];
  expect(JSON.parse(report).captions).toEqual({count: 2, roles: 2, selectedCount: 1, included: true});
  expect(report).not.toMatch(/Privat|Selected|Original\.de|Translation\.en/);
  fireEvent.click(button('otio.apply'));
  const project = useProjectStore.getState().project;
  expect(project.video?.captions?.fcpxRole).toBe('Translation.en');
  expect(JSON.stringify(project)).not.toMatch(/Privat|Original\.de/);
  fireEvent.click(button('delivery.reviewCuts'));
  selectFormat('fcpxml');
  expect(screen.queryByText('otio.saveSrt')).toBeNull();
  fireEvent.click(screen.getByLabelText('otio.includeCaptions'));
  for (const key of ['saveFcpx', 'saveSrt', 'saveVtt', 'report']) fireEvent.click(button('otio.' + key));
  const [, fcpx, srt, vtt, exported] = saveText.mock.calls;
  expect(fcpx[0]).toContain('role="Translation.en"');
  expect(fcpx[0]).toContain('<text>Selected &amp; safe</text>');
  expect(srt).toEqual(['1\n00:00:00,000 --> 00:00:02,000\nSelected & safe\n', fcpx[1], 'srt']);
  expect(vtt).toEqual(['WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.000\nSelected &amp; safe\n', fcpx[1], 'vtt']);
  expect(exported[0]).not.toMatch(/Selected|Translation\.en|Unreviewed/);
  fireEvent.click(screen.getByLabelText('otio.includeCaptions'));
  expect(screen.queryByText('otio.saveVtt')).toBeNull();
  fireEvent.click(screen.getByLabelText('otio.includeCaptions'));
  const lane = project.video!.captions!;
  act(() => useProjectStore.setState({project: {...project, video: {...project.video!,
    captions: {...lane, cues: [{...lane.cues[0], text: 'Unreviewed'}]}}}}));
  expect(screen.getByRole('alert')).toHaveTextContent('otio.stale');
  expect(screen.queryByText('otio.saveSrt')).toBeNull();
  expect(screen.queryByText('otio.saveVtt')).toBeNull();
  expect(screen.queryByText('otio.saveFcpx')).toBeNull();
});
