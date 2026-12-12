import {expect, it} from 'vitest';
import {captionSidecar} from '../../../src/lib/interchange/captionSidecars';
import {selectCaptions} from '../../../src/lib/interchange/fcpxmlCaptions';
import type {CutTimeline} from '../../../src/lib/interchange/model';
import {parseTranscript} from '../../../src/lib/transcript';

function edit(text = 'März & Mai'): CutTimeline {
  return {
    name: 'Private project', globalStart: 3600, duration: 3, frameRate: 25, markers: [], warnings: [],
    media: [{key: 'camera', name: 'Original.mov', kind: 'Video', sourceStart: 7200}],
    tracks: [{kind: 'Video', enabled: true, name: 'Picture', clips: [
      {mediaKey: 'camera', name: 'Shot', startTime: .4, sourceOffset: 3, duration: 1.6},
    ]}],
    captions: [{start: .2, end: .6, text}, {start: .8, end: 1.6, text: 'שלום\r\n🎬\r 00:01:23,456 '}],
  };
}

it('uses reviewed record times and plain caption text only, keeping clock-like dialogue intact', () => {
  const cuts = edit();
  Object.assign(cuts.captions![0], {speaker: 'Private speaker', words: [{text: 'Hidden'}]});
  const original = structuredClone(cuts);
  expect(captionSidecar(cuts, 'srt')).toBe(
    '1\n00:00:00,200 --> 00:00:00,600\nMärz & Mai\n\n2\n00:00:00,800 --> 00:00:01,600\nשלום\n🎬\n 00:01:23,456 \n');
  expect(captionSidecar(cuts, 'vtt')).toBe(
    'WEBVTT\n\n1\n00:00:00.200 --> 00:00:00.600\nMärz &amp; Mai\n\n2\n00:00:00.800 --> 00:00:01.600\nשלום\n🎬\n 00:01:23,456 \n');
  expect(cuts).toEqual(original);
});

it.each(['srt', 'vtt'] as const)('rounds every %s boundary directly from frame numbers at fractional rates', format => {
  const cuts = edit();
  cuts.frameRate = 24000 / 1001;
  const at = (frame: number) => frame * 1001 / 24000;
  cuts.captions = [
    {start: at(12) - 1e-12, end: at(13), text: 'First'},
    {start: at(13), end: at(14), text: 'Next'},
    {start: at(36), end: at(37), text: 'Last'},
  ];
  const actual = parseTranscript(captionSidecar(cuts, format));
  expect(actual.map(({start, end, text}) => [start, end, text])).toEqual([
    [.501, .542, 'First'], [.542, .584, 'Next'], [1.502, 1.543, 'Last'],
  ]);
});

it('keeps elapsed time across a drop-frame boundary and never wraps at midnight', () => {
  const cuts = edit();
  cuts.frameRate = 30000 / 1001;
  cuts.dropFrame = true;
  cuts.duration = 86401;
  const at = (frame: number) => frame * 1001 / 30000;
  cuts.captions = [
    {start: at(1799), end: at(1800), text: 'Minute'},
    {start: at(2589410), end: at(2589411), text: 'Day'},
  ];
  const cues = captionSidecar(cuts, 'vtt');
  expect(captionSidecar({...cuts, frameRate: 29.97}, 'vtt')).toBe(cues);
  expect(cues).toContain('00:01:00.027 --> 00:01:00.060');
  expect(cues).toContain('23:59:59.980 --> 24:00:00.014');
});

it('escapes literal markup, entities and timing arrows in VTT, never passing them through as SRT', () => {
  const cuts = edit('<v Eva> x &lt; <!-- -->');
  expect(captionSidecar(cuts, 'vtt')).toContain('&lt;v Eva&gt; x &amp;lt; &lt;!-- --&gt;');
  for (const text of ['<b>hi</b>', '&lt;', '&#9;', '&#xD;', '{\\an8}', '{y:i}', 'A --> B']) {
    expect(() => captionSidecar(edit(text), 'srt')).toThrow('otio.captionSrtMarkup');
  }
  expect(captionSidecar(edit('x < 3 & y > 8'), 'srt')).toContain('x < 3 & y > 8');
});

it.each(['srt', 'vtt'] as const)('refuses unrepresentable or unreviewed %s cues', format => {
  const cuts = edit();
  const first = cuts.captions![0];
  const invalid = (input: CutTimeline) => expect(() => captionSidecar(input, format)).toThrow('otio.captionSidecarInvalid');
  for (const text of ['\nA', 'A\r', 'A\r\n \r\nB', 'A\n\n00:00:00,000 --> 00:00:00,100', 'A\0', 'A\ud800']) {
    invalid(edit(text));
  }
  invalid({...cuts, tracks: []});
  invalid({...cuts, frameRate: 25.01});
  invalid({...cuts, duration: .4});
  for (const captions of [undefined, [], [first, first], [{...first, end: .62}], [{...first, start: NaN}]]) {
    invalid({...cuts, captions});
  }
});

it('requires a resolved lane and never shares a second language or the role label', () => {
  const cuts = edit();
  cuts.captionTracks = [
    {role: 'Subtitles.en', cues: [{start: 0, end: 2, text: 'Private'}]},
    {role: 'Subtitles.de', cues: [{start: 0, end: 2, text: 'Guten Tag'}]},
  ];
  expect(() => captionSidecar(cuts, 'vtt')).toThrow('otio.captionSidecarInvalid');
  expect(captionSidecar(selectCaptions(cuts, 1), 'vtt')).toBe('WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.000\nGuten Tag\n');
});

it('limits encoded UTF-8 size before joining a large sidecar', () => {
  const cuts = edit();
  const text = '話'.repeat(4000);
  cuts.duration = 700;
  cuts.captions = Array.from({length: 700}, (_, i) => ({start: i, end: i + 1, text}));
  expect(() => captionSidecar(cuts, 'srt')).toThrow('otio.captionSidecarInvalid');
});

it.each(['srt', 'vtt'] as const)('reads %s text back with every authored space and normalized line break', format => {
  const cuts = edit('  M & M   ');
  const restored = parseTranscript(captionSidecar(cuts, format));
  expect(restored.map(cue => cue.text)).toEqual(['  M & M   ', 'שלום\n🎬\n 00:01:23,456 ']);
});

it('decodes supported WebVTT escapes once and only in WebVTT dialogue', () => {
  const text = '  &amp;lt; &lt; &gt; &nbsp;&lrm;שלום&rlm; &unknown;  ';
  const timed = '1\r\n00:00:01.000 --> 00:00:02.000\r\n' + text + '\r\n';
  expect(parseTranscript('\uFEFFWEBVTT - EN\r\n\r\n' + timed)[0].text)
    .toBe('  &lt; < > \u00a0\u200eשלום\u200f &unknown;  ');
  expect(parseTranscript(timed)[0].text).toBe(text);
  expect(parseTranscript(JSON.stringify([{start: 1, end: 2, text}]))[0].text).toBe(text);
});
