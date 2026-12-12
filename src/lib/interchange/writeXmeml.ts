import type { CutItem, CutKind, CutMedia, CutTimeline } from './model';
import { mixLossWarnings, validCutAudio } from './audioLevels';
import { premiereAudioTicks, ticksForFrames } from './premiereTime';
import { cutFrameOffset, fitsDissolve } from './dissolves';
import { maxXmlLevel, xmlGainKeys, xmlLevel } from './xmemlLevels';
import { formatTimecode, xmemlRate } from './xmemlTime';

type Rate = ReturnType<typeof xmemlRate>;
interface Source {
  media: CutMedia;
  id: string;
  rate: Rate;
  duration: number;
  written: boolean;
}
interface Clip {
  id: string;
  name: string;
  source: Source;
  start: number;
  end: number;
  input: number;
  output: number;
  ticks?: string;
  dissolve?: CutItem['dissolve'];
  level: string;
  channel: number;
  links: string[];
}
interface Lane {
  name: string;
  enabled: boolean;
  clips: Clip[];
  stereoSide?: 0 | 1;
}

const bool = (b: boolean) => b ? 'TRUE' : 'FALSE';
const rateXml = (r: Rate) => `<rate><timebase>${r.timebase}</timebase><ntsc>${bool(r.ntsc)}</ntsc></rate>`;
const maxSeconds = 7 * 24 * 3600;
const epsilon = 1e-9;
// Resolve half-frame ties consistently when an end is a sum of two doubles
// and the adjacent start is the same point stored as a single double.
const nearest = (seconds: number, fps: number) => Math.round((seconds + epsilon / 2) * fps);

/** FCP 7 XML v5, flat edits and simple dissolves. Record positions are on the sequence clock.
 * Source in/out points count frames from the file start, independently of reel TC.
 * https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/Elements/Elements.html
 */
export function writeXmeml(cuts: CutTimeline, language: 'en' | 'de' = 'en'): {text: string; warnings: string[]} {
  const tr = (en: string, de: string) => language === 'de' ? de : en;
  const warnings = new Set<string>();
  function warn(message: string) {
    if (warnings.size < 63) warnings.add(message);
    else warnings.add(tr('Additional warnings omitted.', 'Weitere Hinweise ausgeblendet.'));
  }
  for (const warning of mixLossWarnings(cuts, 'xmeml', language)) warn(warning);
  const over = cuts.tracks.reduce((total, track) => total +
    track.clips.filter(c => (c.audio?.gain ?? 1) > maxXmlLevel).length, 0);
  if (over) warn(tr(
    `xmeml resets clip gains above ${maxXmlLevel} to 0 dB. Affected clips · ${over}.`,
    `xmeml setzt Clip-Pegel über 3,98109 auf 0 dB. Betroffene Clips · ${over}.`));
  for (const warning of cuts.warnings) warn(warning);
  let context = '';
  function fail(en: string, de: string): never {
    throw new Error(context + tr(en, de));
  }
  function limit(): never {
    return fail('This edit exceeds the XML exchange limits.', 'Der Schnitt überschreitet die XML-Austauschgrenzen.');
  }
  function escape(value: string, max = 512) {
    if (value.length > max) limit();
    if (/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(value)) {
      fail('Invalid XML character.', 'Ungültiges XML-Zeichen.');
    }
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;');
  }
  function positive(n: number) {
    if (!(Number.isSafeInteger(n) && n > 0)) fail('Invalid media properties.', 'Ungültige Medieneigenschaften.');
    return n;
  }
  function rate(value?: number): Rate {
    if (value === undefined) fail('Choose a frame rate for XML.', 'Für XML eine Bildrate wählen.');
    try { return xmemlRate(value); }
    catch { return fail(`Unsupported XML rate (${value} fps).`, `Nicht unterstützte XML-Bildrate (${value} fps).`); }
  }
  function drift(delta: number, hz?: number) {
    const samples = hz ? ` · ${Math.round(delta * hz)} ${tr('samples', 'Samples')}` : '';
    return `(${(delta * 1000).toFixed(3)} ms${samples})`;
  }
  function frame(seconds: number, fps: number, label: string, hz?: number) {
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > maxSeconds) fail('Invalid XML time.', 'Ungültige XML-Zeit.');
    const n = nearest(seconds, fps);
    if (n / fps > maxSeconds) limit();
    const delta = n / fps - seconds;
    if (Math.abs(delta) > epsilon) {
      warn(context + label + tr(' rounded ', ' gerundet ') + drift(delta, hz) + '.');
    }
    return n;
  }
  function timecode(seconds: number, r: Rate, drop: boolean, reel?: string) {
    const n = frame(seconds, r.fps, 'Timecode');
    let value: string;
    try { value = formatTimecode(n, r.fps, drop); }
    catch { return fail('Unrepresentable XML timecode.', 'Timecode ist in XML nicht darstellbar.'); }
    const tape = reel ? `<reel><name>${escape(reel)}</name></reel>` : '';
    return `<timecode>${rateXml(r)}<string>${value}</string><frame>${n}</frame><displayformat>${drop ? 'DF' : 'NDF'}</displayformat>${tape}</timecode>`;
  }
  function characteristics(kind: CutKind, data: CutMedia | CutTimeline, r: Rate) {
    let fields = '';
    if (kind === 'Video') {
      fields = rateXml(r);
      if (data.width !== undefined && data.height !== undefined) {
        fields += `<width>${positive(data.width)}</width><height>${positive(data.height)}</height>`;
      }
    } else if (data.sampleRate !== undefined) fields = `<samplerate>${positive(data.sampleRate)}</samplerate>`;
    return fields && `<samplecharacteristics>${fields}</samplecharacteristics>`;
  }
  function fileXml(file: Source) {
    const {media, rate: r, id, duration} = file;
    if (file.written) return `<file id="${id}"/>`;
    file.written = true;
    context = media.name + ' · ';
    // XMEML pathurl is a local file URL. Leave relative paths and network
    // locations offline rather than rebasing them on a different machine.
    let path = '';
    if (media.url && /^file:\/\/(?:localhost)?\/[^/]/i.test(media.url)) {
      path = `<pathurl>${escape(media.url, 8192)}</pathurl>`;
    } else {
      warn(context + tr('No local file URL. Relink this file.', 'Keine lokale Datei-URL. Datei neu verknüpfen.'));
    }
    if (media.duration === undefined) warn(context + tr(
      'Source length unknown. XML uses the last out point.', 'Quelllänge unbekannt. XML verwendet den letzten Out-Punkt.'));
    const tc = timecode(media.sourceStart ?? 0, r, media.sourceDropFrame ?? false, media.reel);
    const samples = characteristics(media.kind, media, r);
    const channels = media.channels ?? 1;
    const details = media.kind === 'Video' ? `<video>${samples}</video>`
      : `<audio>${samples}<channelcount>${channels}</channelcount><layout>${channels === 2 ? 'stereo' : 'mono'}</layout></audio>`;
    return `<file id="${id}"><name>${escape(media.name || id)}</name>${path}${rateXml(r)}<duration>${duration}</duration>${tc}<media>${details}</media></file>`;
  }

  if (cuts.tracks.length > 128 || cuts.media.length > 512 || cuts.markers.length > 2000) limit();
  const project = rate(cuts.frameRate);
  const {fps} = project;
  const duration = frame(cuts.duration, fps, tr('Sequence duration', 'Sequenzdauer'));
  const tc = timecode(cuts.globalStart, project, cuts.dropFrame ?? false);
  warn(tr('Readers may ignore Premiere track names.', 'Nicht alle Programme übernehmen Premiere-Spurnamen.'));
  if (cuts.tracks.some(t => !t.enabled)) warn(tr(
    'Check muted and hidden tracks on return. Some readers ignore track switches.',
    'Stumme und ausgeblendete Spuren beim Öffnen prüfen. Manche Programme ignorieren die Spurschalter.'));
  const files = new Map<string, Source>();
  for (const media of cuts.media) {
    context = media.name + ' · ';
    if (files.has(media.key)) fail('Duplicate media key.', 'Doppelter Medienschlüssel.');
    const r = rate(media.sourceRate ?? fps);
    const length = media.duration === undefined ? 0 : frame(media.duration, r.fps, tr('File duration', 'Dateidauer'));
    if (media.kind === 'Audio') {
      if (media.channels === undefined) warn(context + tr('Unknown channel count. Assuming mono.', 'Kanalzahl unbekannt. Mono angenommen.'));
      else if (![1, 2].includes(media.channels)) fail('XML requires mono or stereo.', 'XML erfordert Mono oder Stereo.');
    }
    files.set(media.key, {media, rate: r, id: 'file-' + (files.size + 1), duration: length, written: false});
  }

  // Build references first. Each member needs the same full link array,
  // including forward references and both halves of a stereo source.
  const lanes: Record<CutKind, Lane[]> = {Audio: [], Video: []};
  const groups = new Map<string, {links: string[]; pairs: number}>();
  let count = 0, longest = 0, keyNodes = 0;
  for (const track of cuts.tracks) {
    context = track.name + ' · ';
    const tracks = lanes[track.kind];
    const firstLane = tracks.length;
    // Premiere's exploded-track attributes tell readers such as OTIO to
    // consume the stereo source once. Keep any mono clips on a distinct lane.
    const isStereo = (key: string) => track.kind === 'Audio' && files.get(key)?.media.channels === 2;
    const stereoLane = track.clips.some(c => isStereo(c.mediaKey));
    const singleLane = !stereoLane || track.clips.some(c => !isStereo(c.mediaKey));
    const lane = {name: track.name, enabled: track.enabled};
    if (singleLane) tracks.push({...lane, clips: []});
    if (stereoLane) {
      if (singleLane) warn(track.name + ' · ' + tr('Mono and stereo use separate tracks.', 'Mono und Stereo erhalten getrennte Spuren.'));
      for (const stereoSide of [0, 1] as const) tracks.push({...lane, clips: [], stereoSide});
    }
    if (lanes.Audio.length + lanes.Video.length > 128) limit();
    let prevEnd = 0, prevFrame = 0;
    for (const [index, clip] of track.clips.entries()) {
      context = `${track.name} · ${index + 1} · ${clip.name} · `;
      const file = files.get(clip.mediaKey);
      if (clip.speed !== undefined) fail('Render speed changes to WAV before exporting.',
        'Tempoänderungen vor dem Export als WAV rendern.');
      if (!file || file.media.kind !== track.kind) fail('Missing or mismatched source.', 'Fehlende oder falsche Quelle.');
      if (clip.audio !== undefined && (track.kind !== 'Audio' || !validCutAudio(clip.audio, clip.duration))) {
        fail('Invalid audio clip levels.', 'Ungültige Audio-Clip-Pegel.');
      }
      const {media, rate: r} = file;
      const hz = track.kind === 'Audio' ? media.sampleRate ?? cuts.sampleRate : undefined;
      const endTime = clip.startTime + clip.duration;
      // Round each absolute boundary once. Off-grid edits must not accumulate
      // duration errors or change the speed by rounding source out separately.
      const start = frame(clip.startTime, fps, 'Start', hz);
      const end = frame(endTime, fps, tr('End', 'Ende'), hz);
      if (clip.dissolve || track.clips[index + 1]?.dissolve) {
        // Do not shorten a handle, change alignment, or send the other half
        // of a transition to another (mono vs stereo) physical lane.
        if (media.duration === undefined || r.fps !== fps || Math.abs(start / fps - clip.startTime) > epsilon ||
            Math.abs(end / fps - endTime) > epsilon || (clip.dissolve && (
              !fitsDissolve(track.clips[index - 1], clip) ||
              isStereo(track.clips[index - 1].mediaKey) !== isStereo(clip.mediaKey)))) {
          fail('A dissolve needs two matching lanes, full handles and exact cuts on the sequence frame grid.',
            'Eine Überblendung erfordert passende Kanäle, vollständige Überhänge und exakte Schnitte im Bildraster der Sequenz.');
        }
        warn(tr('Check dissolve timing and linear audio fades against a reference render.',
          'Überblendungszeiten und lineare Audioblenden mit einer Referenzausgabe vergleichen.'));
      }
      if ((!clip.dissolve && (clip.startTime < prevEnd - epsilon || start < prevFrame)) || endTime > cuts.duration + epsilon) {
        fail('Overlapping or out-of-range cut.', 'Überlappender Schnitt oder Schnitt außerhalb der Sequenz.');
      }
      if (end <= start || (clip.startTime > prevEnd + epsilon && start === prevFrame)) {
        fail('A clip or gap would disappear on the XML frame grid. Use OTIO.',
          'Ein Clip oder eine Lücke würde im XML-Bildraster entfallen. OTIO verwenden.');
      }
      prevEnd = endTime;
      prevFrame = end;
      longest = Math.max(longest, endTime);

      const input = frame(clip.sourceOffset, r.fps, 'In', hz);
      const span = Math.round((end - start) * r.fps / fps);
      if (Math.abs(span / r.fps - (end - start) / fps) > epsilon) {
        fail('Duration is not exact at both frame rates. Use OTIO.', 'Dauer ist bei beiden Bildraten nicht exakt darstellbar. OTIO verwenden.');
      }
      const output = input + span;
      let level = xmlLevel(clip.audio?.gain ?? 1);
      if (clip.xmlGain !== undefined) {
        // Bound the added element count before accumulating the physical
        // lanes. The final byte and node checks also cover links and files.
        keyNodes += 3 * (media.channels ?? 1) * clip.xmlGain.length;
        if (keyNodes > 200000) limit();
        const keyed = track.kind === 'Audio' && !clip.dissolve && !track.clips[index + 1]?.dissolve &&
          (clip.audio?.gain ?? 1) === 1 && !clip.audio?.fadeInDuration && !clip.audio?.fadeOutDuration &&
          Math.abs(clip.sourceOffset - input / r.fps) <= epsilon && Math.abs(clip.duration - span / r.fps) <= epsilon &&
          Math.abs(clip.startTime - start / fps) <= epsilon && Math.abs(endTime - end / fps) <= epsilon &&
          xmlGainKeys(clip.xmlGain, {from: input, to: output, rate: r.fps, start: clip.startTime});
        if (!keyed) fail('Invalid or off-grid Audio Levels keyframes.', 'Ungültige Audiopegel-Keyframes oder abweichendes Bildraster.');
        level = keyed;
      }
      if (output / r.fps > maxSeconds || (media.duration !== undefined &&
          (clip.sourceOffset + clip.duration > media.duration + 1e-6 || output / r.fps > media.duration + 1e-6))) {
        fail('The XML cut would exceed the source length. Use OTIO.', 'Der XML-Schnitt würde die Quelllänge überschreiten. OTIO verwenden.');
      }
      const delta = span / r.fps - clip.duration;
      if (Math.abs(delta) > epsilon) {
        const outDelta = output / r.fps - (clip.sourceOffset + clip.duration);
        warn(context + tr('Duration rounded ', 'Dauer gerundet ') + drift(delta, hz) + ' · Out ' + drift(outDelta, hz) + '.');
      }
      if (media.duration === undefined) file.duration = Math.max(file.duration, output);
      // Keep both the frame fallback and the refined out point playable,
      // even if file duration itself rounded down to the last XML frame.
      const ticks = track.kind === 'Audio' && media.sampleRate && Math.abs(delta) <= epsilon &&
        Math.abs(clip.sourceOffset - input / r.fps) > epsilon &&
        clip.sourceOffset + span / r.fps <= file.duration / r.fps + epsilon
        ? premiereAudioTicks(clip.sourceOffset, media.sampleRate, input, output, r.fps) : undefined;
      if (ticks) warn(tr(
        'Audio source trims include Premiere ticks. Readers that ignore them use the rounded XML frames.',
        'Audio-Quellschnitte enthalten Premiere-Ticks. Programme ohne Tick-Unterstützung verwenden die gerundeten XML-Bilder.'));

      const group = (clip.linkGroup && groups.get(clip.linkGroup)) || {links: [] as string[], pairs: 0};
      if (clip.linkGroup) groups.set(clip.linkGroup, group);
      const {links} = group;
      const stereo = isStereo(clip.mediaKey);
      const pair = stereo ? `<groupindex>${++group.pairs}</groupindex>` : '';
      for (let channel = 1; channel <= (stereo ? 2 : 1); channel++) {
        const laneIndex = firstLane + (stereo && singleLane ? 1 : 0) + channel;
        const lane = tracks[laneIndex - 1];
        if (++count > 10000 || links.length >= 64) limit();
        const id = 'clipitem-' + count;
        lane.clips.push({id, name: clip.name, source: file, channel, start, end, input, output, links, ticks, level, dissolve: clip.dissolve});
        links.push(`<link><linkclipref>${id}</linkclipref><mediatype>${track.kind.toLowerCase()}</mediatype>` +
          `<trackindex>${laneIndex}</trackindex><clipindex>${lane.clips.length}</clipindex>${pair}</link>`);
      }
    }
  }
  context = '';
  if (!count) fail('No cuts to export.', 'Keine Schnitte für den Export.');
  if (cuts.duration > longest + epsilon) {
    if (duration === nearest(longest, fps)) fail('The trailing gap would disappear. Use OTIO.', 'Die letzte Lücke würde entfallen. OTIO verwenden.');
    warn(tr('Check the final gap. Some readers end the sequence at the last clip.',
      'Letzte Lücke prüfen. Manche Programme beenden die Sequenz am letzten Clip.'));
  }

  // Limit output incrementally, including link expansion and escaped names.
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let bytes = 0, nodes = 0;
  function append(chunk: string) {
    bytes += encoder.encode(chunk).length;
    nodes += chunk.match(/<[a-z]/g)?.length ?? 0;
    if (bytes > 8 * 1024 * 1024 || nodes > 200000) limit();
    chunks.push(chunk);
  }
  append('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5"><sequence id="sequence-1">\n');
  append(`<name>${escape(cuts.name || 'CrispAudio')}</name><duration>${duration}</duration>${rateXml(project)}${tc}<media>\n`);
  for (const kind of ['Video', 'Audio'] as const) {
    if (!lanes[kind].length) continue;
    const tag = kind.toLowerCase();
    const format = characteristics(kind, cuts, project);
    append(`<${tag}>` + (format && `<format>${format}</format>`) + '\n');
    for (const lane of lanes[kind]) {
      context = lane.name + ' · ';
      const label = escape(lane.name).replaceAll('"', '&quot;').replaceAll('\t', '&#9;').replaceAll('\n', '&#10;');
      const attributes = lane.stereoSide === undefined ? ''
        : ` totalExplodedTrackCount="2" currentExplodedTrackIndex="${lane.stereoSide}"`;
      append(`<track MZ.TrackName="${label}"${attributes}><enabled>${bool(lane.enabled)}</enabled><locked>FALSE</locked>\n`);
      for (const [i, c] of lane.clips.entries()) {
        const {id, name, source, input, output, start, end, channel, links} = c;
        context = name + ' · ';
        if (c.dissolve) {
          const {alignment} = c.dissolve;
          const tail = lane.clips[i - 1].end;
          const ticks = ticksForFrames(cutFrameOffset(tail - start, alignment), fps);
          const effect = kind === 'Video' ? 'Cross Dissolve' : 'Cross Fade (0dB)';
          append(`<transitionitem><start>${start}</start><end>${tail}</end><alignment>${alignment}</alignment>` +
            (ticks === undefined ? '' : `<cutPointTicks>${ticks}</cutPointTicks>`) + rateXml(project) +
            `<effect><name>${effect}</name><effectid>${effect}</effectid><effecttype>transition</effecttype>` +
            `<mediatype>${tag}</mediatype><startratio>0</startratio><endratio>1</endratio><reverse>FALSE</reverse></effect></transitionitem>\n`);
        }
        append(`<clipitem id="${id}"><name>${escape(name || source.media.name || id)}</name><enabled>TRUE</enabled>` +
          `<duration>${source.duration}</duration>${rateXml(source.rate)}<start>${c.dissolve ? -1 : start}</start>` +
          `<end>${lane.clips[i + 1]?.dissolve ? -1 : end}</end><in>${input}</in><out>${output}</out>` +
          `${c.ticks ?? ''}${fileXml(source)}<sourcetrack><mediatype>${tag}</mediatype><trackindex>${channel}</trackindex></sourcetrack>` +
          c.level + (links.length > 1 ? links.join('') : '') + '</clipitem>\n');
      }
      append('</track>\n');
    }
    append(`</${tag}>\n`);
  }
  append('</media>\n');
  for (const marker of cuts.markers) {
    context = marker.name + ' · ';
    const start = frame(marker.start, fps, 'Marker');
    const end = marker.duration === 0 ? -1 : frame(marker.start + marker.duration, fps, tr('Marker end', 'Markerende'));
    if (marker.duration !== 0 && end <= start) fail('Marker range would disappear. Use OTIO.', 'Markerbereich würde entfallen. OTIO verwenden.');
    append(`<marker><name>${escape(marker.name)}</name><in>${start}</in><out>${end}</out></marker>\n`);
  }
  append('</sequence></xmeml>\n');
  return {text: chunks.join(''), warnings: [...warnings]};
}
