import {Blob as NodeBlob} from 'node:buffer';
import {gzipSync} from 'node:zlib';
import {afterEach, expect, it, vi} from 'vitest';
import {readPremiere} from '../../../src/lib/interchange/readPremiere';
import {applyCuts, matchCutMedia} from '../../../src/lib/interchange/applyCuts';
import type {AudioSource, TimelineProject} from '../../../src/types/audio';

const hz = 254016000000n;
const sample = 5292000n;
const sixDays = hz * 6n * 86400n;
const layout = '<AudioChannelLayout>[{"channellabel":100},{"channellabel":101}]</AudioChannelLayout>';
const direct = '<VideoMediaSource ObjectID="vs"><MediaSource><Media ObjectURef="m"/></MediaSource></VideoMediaSource>';
const nested = '<VideoSequenceSource ObjectID="vs"><SequenceSource><Sequence ObjectURef="child"/></SequenceSource></VideoSequenceSource>';
const project = `<PremiereData Version="3">
  <Project ObjectID="1"/>
  <Sequence ObjectUID="child"><Name>Abend</Name></Sequence>
  <Sequence ObjectUID="edit"><Name>Abend</Name>
    <Node><Properties><MZ.ZeroPoint>${hz * 3600n}</MZ.ZeroPoint>
      <MZ.Sequence.VideoTimeDisplayFormat>102</MZ.Sequence.VideoTimeDisplayFormat></Properties></Node>
    <MarkerOwner><Markers ObjectRef="list"/></MarkerOwner>
    <PersistentGroupContainer><LinkContainer><Links><Link ObjectRef="pair"/></Links></LinkContainer></PersistentGroupContainer>
    <TrackGroups><TrackGroup><Second ObjectRef="vg"/></TrackGroup><TrackGroup><Second ObjectRef="ag"/></TrackGroup></TrackGroups>
  </Sequence>
  <VideoTrackGroup ObjectID="vg"><TrackGroup><FrameRate>8475667200</FrameRate><Tracks><Track ObjectURef="v"/></Tracks></TrackGroup>
    <FrameRect>0,0,1920,1080</FrameRect></VideoTrackGroup>
  <AudioTrackGroup ObjectID="ag"><TrackGroup><FrameRate>${sample}</FrameRate><Tracks><Track ObjectURef="a"/></Tracks></TrackGroup></AudioTrackGroup>
  <VideoClipTrack ObjectUID="v"><ClipTrack><Track><IsMuted>true</IsMuted></Track>
    <ClipItems><TrackItems><TrackItem ObjectRef="v"/></TrackItems></ClipItems></ClipTrack></VideoClipTrack>
  <AudioClipTrack ObjectUID="a"><ClipTrack><Track><Node><Properties><MZ.TrackName>Ton</MZ.TrackName></Properties></Node></Track>
    <ClipItems><TrackItems><TrackItem ObjectRef="a"/></TrackItems></ClipItems></ClipTrack></AudioClipTrack>
  <VideoClipTrackItem ObjectID="v"><ClipTrackItem><TrackItem><End>${hz}</End></TrackItem><SubClip ObjectRef="tv"/></ClipTrackItem></VideoClipTrackItem>
  <AudioClipTrackItem ObjectID="a"><ClipTrackItem>
    <TrackItem><Start>${sample}</Start><End>${hz + sample}</End></TrackItem><SubClip ObjectRef="ta"/></ClipTrackItem></AudioClipTrackItem>
  <SubClip ObjectID="tv"><Name>Camera</Name><Clip ObjectRef="cv"/></SubClip>
  <SubClip ObjectID="ta"><Name>Atmo</Name><Clip ObjectRef="ca"/></SubClip>
  <VideoClip ObjectID="cv"><Clip><Source ObjectRef="vs"/><InPoint>${hz}</InPoint><OutPoint>${2n * hz}</OutPoint></Clip></VideoClip>
  <AudioClip ObjectID="ca"><Clip><Source ObjectRef="as"/><InPoint>${sixDays + sample}</InPoint>
    <OutPoint>${sixDays + hz + sample}</OutPoint></Clip>${layout}</AudioClip>
  ${direct}
  <AudioMediaSource ObjectID="as"><MediaSource><Media ObjectURef="m"/></MediaSource></AudioMediaSource>
  <Media ObjectUID="m"><Title>Rushes</Title><FilePath>/edit/A.mov</FilePath><VideoStream ObjectRef="picture"/><AudioStream ObjectRef="sound"/></Media>
  <VideoStream ObjectID="picture"><FrameRate>8475667200</FrameRate><Duration>${2n * hz}</Duration></VideoStream>
  <AudioStream ObjectID="sound"><FrameRate>${sample}</FrameRate>${layout}</AudioStream>
  <Link ObjectID="pair"><TrackItemGroup><TrackItems><TrackItem ObjectRef="v"/><TrackItem ObjectRef="a"/></TrackItems></TrackItemGroup></Link>
  <Markers ObjectID="list"><Markers><Marker><Second ObjectRef="end"/></Marker><Marker><Second ObjectRef="range"/></Marker></Markers></Markers>
  <Marker ObjectID="end"><DVAMarker>{"DVAMarker":{"mName":"End","mStartTime":{"ticks":${hz}},"mLocation":"https://example.invalid/"}}</DVAMarker></Marker>
  <Marker ObjectID="range"><DVAMarker>{"DVAMarker":{"mName":"Ü","mStartTime":{"ticks":0},"mDuration":{"ticks":${sample}}}}</DVAMarker></Marker>
</PremiereData>`;
const blob = (value: string | Uint8Array) => new NodeBlob([value]) as unknown as Blob;
const parse = (data: string | Uint8Array) => readPremiere(blob(data), 'uid:edit');
afterEach(() => vi.unstubAllGlobals());

it('reviews the selected sequence by UID, keeping the clock, an A/V split and a sample slip six days into the file', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const cuts = await parse(gzipSync(project));
  expect(cuts).toEqual(await parse(project));
  expect(cuts).toMatchObject({name: 'Abend', frameRate: 30000/1001, dropFrame: true, globalStart: 3600, sampleRate: 48000,
    width: 1920, height: 1080, duration: 1 + 1/48000,
    markers: [{name: 'Ü', start: 0, duration: 1/48000}, {name: 'End', start: 1, duration: 0}],
    tracks: [
      {kind: 'Video', enabled: false, clips: [{startTime: 0, sourceOffset: 1, name: 'Camera', duration: 1, linkGroup: 'id:pair'}]},
      {kind: 'Audio', enabled: true, name: 'Ton', clips: [{startTime: 1/48000, sourceOffset: 518400 + 1/48000,
        name: 'Atmo', duration: 1, linkGroup: 'id:pair'}]},
    ],
    media: [{kind: 'Video', duration: 2}, {kind: 'Audio', sampleRate: 48000, channels: 2}],
  });
  expect(cuts.media[0].key).not.toBe(cuts.media[1].key);
  expect(fetch).not.toHaveBeenCalled();
  await expect(readPremiere(blob(project), 'uid:child')).rejects.toThrow('No audio');
  await expect(readPremiere(blob(project), 'uid:missing')).rejects.toThrow('ambiguous');
  const original = {duration: 0, tracks: [], video: {path: '/edit/A.mov', duration: 2, clips: []}} as unknown as TimelineProject;
  const audio = new Map([['sound', {id: 'sound', filePath: '/edit/A.mov', duration: 518402, channels: 2} as AudioSource]]);
  const next = applyCuts(cuts, original, audio, matchCutMedia(cuts, original, audio));
  expect(original.tracks).toHaveLength(0);
  expect(next.video!.clips![0].linkGroup).toBeTruthy();
  expect(next.tracks[0].segments[0].linkGroup).toBe(next.video!.clips![0].linkGroup);
  expect(next.markers![0].time).toBe(1);
  expect(next.sections![0].end).toBe(1/48000);
});

it('keeps separate render references for nested edits and stills and withholds ambiguous paths', async () => {
  const child = await parse(project.replace(direct, nested));
  expect(child.media[0].url).toBeUndefined();
  expect(child.media[0].key).toContain('uid:child');
  expect(child.tracks[0].clips[0].sourceOffset).toBe(1);
  expect(child.warnings.join(' ')).toMatch(/nested/i);
  const still = await parse(project.replace('</VideoStream>', '<IsStill>true</IsStill></VideoStream>')
    .replace('</Media>', '<ActualMediaFilePath>/other.mov</ActualMediaFilePath></Media>'));
  expect(still.media.every(m => !m.url)).toBe(true);
  expect(still.tracks[0].clips[0]).toMatchObject({duration: 1, sourceOffset: 0});
  expect(still.warnings.join(' ')).toMatch(/stills/);
  await expect(parse(project.replace(direct, nested.replace('child', 'edit')))).rejects.toThrow('Cyclic');
});

it('withdraws a path match if a second use shares the media through a proxy wrapper', async () => {
  const reused = project.replace('<TrackItem ObjectRef="v"/>', '<TrackItem ObjectRef="v"/><TrackItem ObjectRef="v2"/>')
    .replace('</PremiereData>', `<VideoClipTrackItem ObjectID="v2"><ClipTrackItem>
      <TrackItem><Start>${2n * hz}</Start><End>${3n * hz}</End></TrackItem><SubClip ObjectRef="tv2"/></ClipTrackItem></VideoClipTrackItem>
      <SubClip ObjectID="tv2"><Clip ObjectRef="cv2"/></SubClip>
      <VideoClip ObjectID="cv2"><Clip><Source ObjectRef="vs2"/><InPoint>0</InPoint><OutPoint>${hz}</OutPoint></Clip></VideoClip>
      <VideoMediaSource ObjectID="vs2"><MediaSource><Media ObjectURef="m"/><Content><ProxyMedia ObjectURef="p"/></Content>
      </MediaSource></VideoMediaSource><Media ObjectUID="p"><IsProxy>true</IsProxy></Media></PremiereData>`);
  const edit = await parse(reused);
  expect(edit.media).toHaveLength(2);
  expect(edit.media[0].url).toBeUndefined();
  expect(edit.media[1].url).toBe('/edit/A.mov');
  expect(edit.tracks[0].clips.map(c => c.startTime)).toEqual([0, 2]);
  await expect(parse(reused.replace('<Start>' + 2n * hz, '<Start>0'))).rejects.toThrow('Overlapping');
});

it('reads a static audio fader mute and never invents links from filenames', async () => {
  const fader = project.replace('<Link ObjectRef="pair"/>', '')
    .replace('</AudioClipTrack>', '<AudioTrack><ComponentOwner><Components ObjectRef="chain"/></ComponentOwner></AudioTrack></AudioClipTrack>')
    .replace('</PremiereData>', `<AudioComponentChain ObjectID="chain"><ComponentChain><Components>
      <Component ObjectRef="fader"/></Components></ComponentChain></AudioComponentChain>
      <AudioFader ObjectID="fader"><AudioComponent><Component><Params><Param ObjectRef="mute"/></Params></Component></AudioComponent></AudioFader>
      <AudioComponentParam ObjectID="mute"><Name>Mute</Name><CurrentValue>true</CurrentValue></AudioComponentParam></PremiereData>`);
  const edit = await parse(fader);
  expect(edit.tracks[1].enabled).toBe(false);
  expect(edit.tracks.flatMap(t => t.clips).some(c => c.linkGroup)).toBe(false);
  await expect(parse(fader.replace('<Name>Mute', '<Keyframes/><Name>Mute'))).rejects.toThrow(/Automated/);
});

it('refuses partial or unsafe edits and detects even a single inconsistent tick before converting to seconds', async () => {
  for (const [before, after] of [
    [String(sixDays + hz + sample), String(sixDays + hz + sample + 1n)],
    ['<InPoint>', '<InPoint>-'], ['<Clip><Source', '<Clip><TimeRemapping/><Source'],
    ['<Source ObjectRef="vs"', '<PlaybackSpeed>2</PlaybackSpeed><Source ObjectRef="vs"'],
    ['<ClipTrackItem>', '<ClipTrackItem><HeadTransition/>'], ['<ClipTrackItem>', '<ClipTrackItem><IsMuted>true</IsMuted>'],
    ['<Track ObjectURef="v"', '<Track Index="1" ObjectURef="v"'],
    ['<TrackItem ObjectRef="a"/></TrackItems></TrackItemGroup>', '<TrackItem ObjectRef="v"/></TrackItems></TrackItemGroup>'],
    ['<SubClip ObjectRef="tv"', '<SubClip ObjectRef="ta"'], ['<Media ObjectURef="m"', '<Media ObjectURef="missing"'],
    ['</VideoMediaSource>', '<OriginalDuration>1</OriginalDuration></VideoMediaSource>'],
    ['<Duration>' + 2n * hz, '<Duration>' + hz], ['<AudioClip ObjectID="ca">', '<AudioClip ObjectID="ca"><SecondaryIndex>1</SecondaryIndex>'],
    ['"channellabel":100', '"channellabel":101'], ['"ticks":0', '"ticks":9007199254740993'],
    ['<DVAMarker>', '<DVAMarker>bad'], ['<TrackItem ObjectRef="v"/>', '<TrackItem ObjectRef="v"/><TrackItem ObjectRef="v"/>'],
  ]) await expect(parse(project.replace(before, after)), before).rejects.toThrow();
  await expect(readPremiere(blob(project.replace('<ClipTrackItem>', '<ClipTrackItem><TailTransition/>')), 'uid:edit', 'de'))
    .rejects.toThrow('Übergänge');
});

// Wrap an existing sequence in explicitly linked, individually trimmed A/V
// uses. The child has a one-hour display origin unrelated to its clip zero.
function parent(xml: string, id: string, child: string, start: bigint, input: bigint, length: bigint,
  {soundSlip = 0n, soundDelay = 0n, muted = false, uses = 1, kinds = ['Video', 'Audio']} = {}) {
  const pieces = Array.from({length: uses}, (_, i) => id + '-' + i);
  const links = kinds.length === 2 ? pieces : [];
  return xml.replace('</PremiereData>', `
    <Sequence ObjectUID="${id}"><Name>${id}</Name>
      <TrackGroups>${kinds.map(k => `<TrackGroup><Second ObjectRef="${id}-${k}"/></TrackGroup>`).join('')}</TrackGroups>
      <PersistentGroupContainer><LinkContainer><Links>
        ${links.map(p => `<Link ObjectRef="${p}"/>`).join('')}
      </Links></LinkContainer></PersistentGroupContainer>
    </Sequence>
    ${links.map(p => `<Link ObjectID="${p}"><TrackItemGroup><TrackItems>
      <TrackItem ObjectRef="${p}-Video"/><TrackItem ObjectRef="${p}-Audio"/>
    </TrackItems></TrackItemGroup></Link>`).join('')}
    ${kinds.map(k => {
      const audio = k === 'Audio';
      const trim = input + (audio ? soundSlip : 0n);
      return `<${k}TrackGroup ObjectID="${id}-${k}"><TrackGroup>
        <FrameRate>${audio ? sample : 8475667200n}</FrameRate>
        <Tracks><Track ObjectURef="${id}-${k}"/></Tracks></TrackGroup></${k}TrackGroup>
        <${k}ClipTrack ObjectUID="${id}-${k}"><ClipTrack><Track><IsMuted>${muted}</IsMuted></Track>
          <ClipItems><TrackItems>${pieces.map(p => `<TrackItem ObjectRef="${p}-${k}"/>`).join('')}</TrackItems></ClipItems>
        </ClipTrack></${k}ClipTrack>
        ${pieces.map((p, i) => {
          const at = start + (audio ? soundDelay : 0n) + length * BigInt(i);
          return `<${k}ClipTrackItem ObjectID="${p}-${k}"><ClipTrackItem>
            <TrackItem><Start>${at}</Start><End>${at + length}</End></TrackItem>
            <SubClip ObjectRef="sub-${p}-${k}"/></ClipTrackItem></${k}ClipTrackItem>
            <SubClip ObjectID="sub-${p}-${k}"><Clip ObjectRef="clip-${p}-${k}"/></SubClip>
            <${k}Clip ObjectID="clip-${p}-${k}"><Clip><Source ObjectRef="src-${id}-${k}"/>
            <InPoint>${trim}</InPoint><OutPoint>${trim + length}</OutPoint></Clip></${k}Clip>`;
        }).join('')}
        <${k}SequenceSource ObjectID="src-${id}-${k}"><SequenceSource>
          <Sequence ObjectURef="${child}"/></SequenceSource></${k}SequenceSource>`;
    }).join('')}
    </PremiereData>`);
}

const expand = (xml: string, id = 'outer') => readPremiere(blob(gzipSync(xml)), 'uid:' + id, 'en', 'expand');

it('expands two levels in ticks, retaining split trims, child mute and only the outer clock', async () => {
  const middle = parent(project, 'middle', 'edit', hz * 3n, hz / 8n, 3n * hz / 4n);
  const xml = parent(middle, 'outer', 'middle', hz * 8n, 3n * hz + hz / 4n, hz / 4n,
    {soundDelay: 2n * sample, soundSlip: sample, uses: 2});
  const edit = await expand(xml);
  expect(edit.globalStart).toBe(0);
  expect(edit.markers).toEqual([]);
  expect(edit.warnings.join(' ')).toContain('Nested cuts expanded');
  expect(edit.media.map(m => m.key)).toEqual(['media:Video:uid:m', 'media:Audio:uid:m']);
  expect(edit.duration).toBe(8.5 + 2/48000);
  expect(edit.tracks.map(t => t.enabled)).toEqual([false, false, true, true]);
  const [v1, v2, a1, a2] = edit.tracks.flatMap(t => t.clips);
  expect(v1).toMatchObject({startTime: 8, duration: 0.25, sourceOffset: 1.375});
  expect(a1).toMatchObject({startTime: 8 + 2/48000, duration: 0.25, sourceOffset: 518400.375 + 1/48000});
  expect(v2.startTime).toBe(8.25);
  expect(a2.startTime).toBe(8.25 + 2/48000);
  expect(v1.linkGroup).toBeTruthy();
  expect(v1.linkGroup).toBe(a1.linkGroup);
  expect(v2.linkGroup).toBe(a2.linkGroup);
  expect(v1.linkGroup).not.toBe(v2.linkGroup);
  const original = {duration: 0, tracks: [], video: {path: '/edit/A.mov', duration: 2, clips: []}} as unknown as TimelineProject;
  const audio = new Map([['sound', {id: 'sound', filePath: '/edit/A.mov', duration: 518402, channels: 2} as AudioSource]]);
  const next = applyCuts(edit, original, audio, matchCutMedia(edit, original, audio));
  expect(next.tracks[0].segments[0].sourceOffset).toBe(a1.sourceOffset);
  expect(next.video!.tracks!.every(t => !t.visible)).toBe(true);
});

it('selects one kind per nest, inherits parent mute, trims through gaps and drops orphan links', async () => {
  const audio = await expand(parent(project, 'outer', 'edit', 4n * hz, 0n, hz, {kinds: ['Audio'], muted: true}));
  expect(audio.media.map(m => m.kind)).toEqual(['Audio']);
  expect(audio.tracks).toMatchObject([{kind: 'Audio', enabled: false, clips: [
    {startTime: 4 + 1/48000, sourceOffset: 518400 + 1/48000, duration: 1 - 1/48000},
  ]}]);
  expect(audio.tracks[0].clips[0].linkGroup).toBeUndefined();
  const video = await expand(parent(project, 'outer', 'edit', hz, sample, hz, {kinds: ['Video']}));
  expect(video.duration).toBe(2);
  expect(video.media.map(m => m.kind)).toEqual(['Video']);
  expect(video.tracks[0].clips[0]).toMatchObject({startTime: 1, sourceOffset: 1 + 1/48000, duration: 1 - 1/48000});
  const still = await expand(parent(project.replace('</VideoStream>', '<IsStill>true</IsStill></VideoStream>'),
    'outer', 'edit', 0n, hz / 2n, hz / 2n, {kinds: ['Video']}));
  expect(still.tracks[0].clips[0].sourceOffset).toBe(0);
});

it('keeps render review available when a child fails expansion and bounds repeated or deep nests', async () => {
  const outer = parent(project, 'outer', 'edit', hz, 0n, hz);
  const unsupported = outer.replace('<ClipTrackItem>', '<ClipTrackItem><TailTransition/>');
  const rendered = await readPremiere(blob(unsupported), 'uid:outer');
  expect(rendered.media.map(m => m.key)).toEqual(['nested:Video:uid:edit', 'nested:Audio:uid:edit']);
  await expect(expand(unsupported)).rejects.toThrow(/transition/i);
  await expect(expand(outer.replace('Format>102', 'Format>100').replace('8475667200', '10160640000'))).rejects.toThrow(/matching/);
  await expect(expand(outer.replace('<FrameRate>5292000', '<FrameRate>5760000'))).rejects.toThrow(/matching/);
  await expect(expand(outer.replace('<Project ', '<Source.Monitor.Multicam.Enabled/><Project '))).rejects.toThrow(/multicam/i);
  await expect(expand(outer.replace('ObjectURef="edit"', 'ObjectURef="outer"'))).rejects.toThrow(/cyclic/i);
  await expect(expand(parent(project, 'outer', 'edit', 0n, 0n, hz + sample + 1n))).rejects.toThrow(/exceeds/);
  await expect(expand(parent(project, 'outer', 'edit', 0n, 0n, hz, {uses: 33}))).rejects.toThrow(/limit/);
  let xml = project;
  for (let i = 1; i <= 9; i++) xml = parent(xml, 'n' + i, i === 1 ? 'edit' : 'n' + (i - 1), 0n, 0n, hz);
  expect((await expand(xml, 'n8')).media).toHaveLength(2);
  await expect(expand(xml, 'n9')).rejects.toThrow(/limit/);
});
