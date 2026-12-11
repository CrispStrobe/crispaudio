import {gzipSync} from 'node:zlib';
import {Blob as NodeBlob} from 'node:buffer';
import {afterEach, expect, it, vi} from 'vitest';
import {inspectPremiere} from '../../../src/lib/interchange/inspectPremiere';

const wrap = (content: string) => `<?xml version="1.0" encoding="UTF-8"?>
<PremiereData Version="3"><Project ObjectRef="1"/><Project ObjectID="1" Version="45"/>${content}</PremiereData>`;
const project = wrap(`
<Sequence ObjectUID="1"><Node><Properties><MZ.ZeroPoint>9007199254740993</MZ.ZeroPoint></Properties></Node>
  <Name>Übung &amp; Ton</Name>
  <TrackGroups><TrackGroup><Second ObjectRef="2"/></TrackGroup></TrackGroups>
</Sequence>
<Sequence ObjectUID="2"><Name>Übung &amp; Ton</Name></Sequence>
<VideoTrackGroup ObjectID="2"><TrackGroup><FrameRate>8475667200</FrameRate>
  <Tracks><Track ObjectURef="T"/></Tracks>
</TrackGroup></VideoTrackGroup>
<VideoClipTrack ObjectUID="T"><ClipTrack><ClipItems><TrackItems>
  <TrackItem ObjectRef="3"/><TrackItem ObjectRef="4"/><TrackItem ObjectRef="3"/><TrackItem ObjectRef="555"/>
</TrackItems></ClipItems></ClipTrack></VideoClipTrack>
<VideoClipTrackItem ObjectID="3"><ClipTrackItem><SubClip ObjectRef="5"/></ClipTrackItem></VideoClipTrackItem>
<VideoClipTrackItem ObjectID="4"><ClipTrackItem><SubClip ObjectRef="6"/></ClipTrackItem></VideoClipTrackItem>
<SubClip ObjectID="5"><Clip ObjectRef="7"/></SubClip>
<SubClip ObjectID="6"><Clip ObjectRef="8"/></SubClip>
<VideoClip ObjectID="7"><Clip><Source ObjectRef="9"/></Clip></VideoClip>
<VideoClip ObjectID="8"><Clip><Source ObjectRef="10"/></Clip></VideoClip>
<VideoMediaSource ObjectID="9"><MediaSource><Media ObjectURef="A"/></MediaSource></VideoMediaSource>
<VideoSequenceSource ObjectID="10"><SequenceSource><Sequence ObjectURef="2"/></SequenceSource></VideoSequenceSource>
<Media ObjectUID="A">
  <FilePath>../rushes/Á.mov</FilePath><RelativePath>../Á.mov</RelativePath><RelativePath>../Á.mov</RelativePath>
  <ActualMediaFilePath>https://example.invalid/Á.mov</ActualMediaFilePath><OfflineReason>5</OfflineReason>
</Media>
<Media ObjectUID="B"><IsProxy>true</IsProxy><FilePath>clip.aep</FilePath></Media>
<VideoFilterComponent ObjectID="11"><MatchName>AE.ADBE Lumetri</MatchName></VideoFilterComponent>
<VideoFilterComponent ObjectID="12"><Component><DisplayName>Third Party</DisplayName></Component></VideoFilterComponent>
<VideoTransitionTrackItem ObjectID="13"/>
<Caption ObjectID="14"/><Media ObjectUID="C"/>
`);
// Node Blob provides the same arrayBuffer interface as browser file selection.
const blob = (bytes: string | Uint8Array) => new NodeBlob([bytes]) as unknown as Blob;
const inspect = (bytes: string | Uint8Array) => inspectPremiere(blob(bytes));
afterEach(() => vi.unstubAllGlobals());

it('reads plain and gzip XML identically, separates id spaces and never fetches stored paths', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const report = await inspect('\ufeff' + project);
  expect(await inspect(gzipSync(project))).toEqual({...report, compressed: true});
  expect(report).toMatchObject({format: 'PremiereData', compressed: false, version: '3', projectVersion: '45'});
  expect(report.sequences).toMatchObject([
    {key: 'uid:1', name: 'Übung & Ton', zeroPointTicks: '9007199254740993', ticksPerFrame: '8475667200',
      audioTracks: 0, videoTracks: 1, clipItems: 4, unresolved: 1, mediaKeys: ['uid:A'], nestedSequenceKeys: ['uid:2']},
    {key: 'uid:2', name: 'Übung & Ton', clipItems: 0, mediaKeys: [], nestedSequenceKeys: []},
  ]);
  expect(report.media).toHaveLength(3);
  expect(report.media[0]).toMatchObject({
    key: 'uid:A', relativePaths: ['../Á.mov'], filePath: '../rushes/Á.mov',
    actualMediaFilePath: 'https://example.invalid/Á.mov', offlineReason: '5',
  });
  expect(report.filters).toEqual(['AE.ADBE Lumetri', 'Third Party']);
  expect(report.warnings.sort()).toEqual([
    'captions', 'conflict', 'dynamicLink', 'effects', 'lumetri', 'nested', 'noPath', 'offline', 'proxy', 'transitions', 'unresolved',
  ]);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps a nested reference inert even for a cyclic sequence and accepts an empty project', async () => {
  const result = await inspect(project.replace('Sequence ObjectURef="2"', 'Sequence ObjectURef="1"'));
  expect(result.sequences[0].nestedSequenceKeys).toEqual(['uid:1']);
  expect(await inspect(wrap(''))).toMatchObject({sequences: [], media: []});
});

it('rejects malformed or ambiguous XML, cross-dialect declarations, gzip truncation and invalid UTF-8', async () => {
  for (const data of [
    '<xmeml/>', '<PremiereData/>', wrap('<Sequence/>'), wrap('<x>'), wrap('<Project ObjectID="1"/>'),
    wrap('<Sequence ObjectUID="B"/><Media ObjectUID="B"/>'), wrap('<Sequence ObjectUID="B"><Name>A</Name><Name>B</Name></Sequence>'),
    '<!DOCTYPE PremiereData><PremiereData/>', '<!DOCTYPE xmeml><PremiereData/>',
    '<!DOCTYPE PremiereData [<!ENTITY text SYSTEM "https://example.invalid">]><PremiereData/>',
    '<?xml-stylesheet href="https://example.invalid"?><PremiereData/>',
    gzipSync(project).subarray(0, -3), Uint8Array.from([0xff, 0xfe]),
  ]) await expect(inspect(data)).rejects.toThrow('premiereInspector.invalid');
});

it('checks input bytes before reading and limits expanded bytes, nested XML, object count and label length', async () => {
  const arrayBuffer = vi.fn();
  await expect(inspectPremiere({size: 8 * 1024 * 1024 + 1, arrayBuffer} as Blob)).rejects.toThrow('premiereInspector.limit');
  expect(arrayBuffer).not.toHaveBeenCalled();
  for (const data of [
    gzipSync(wrap(' '.repeat(8 * 1024 * 1024))),
    wrap('<n>'.repeat(64) + '</n>'.repeat(64)),
    wrap(Array.from({length: 513}, (_, i) => `<Sequence ObjectUID="${i}"/>`).join('')),
    wrap('<Media ObjectID="2"><FilePath>' + 'a'.repeat(4097) + '</FilePath></Media>'),
  ]) await expect(inspect(data)).rejects.toThrow('premiereInspector.limit');
});

it('refuses compressed input clearly if the runtime has no gzip support', async () => {
  vi.stubGlobal('DecompressionStream', undefined);
  await expect(inspect(gzipSync(project))).rejects.toThrow('premiereInspector.gzip');
  expect((await inspect(project)).compressed).toBe(false);
});
