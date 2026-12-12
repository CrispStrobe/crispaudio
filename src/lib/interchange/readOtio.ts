import {pictureBudget} from './otioPictureLimits';
import {pictureWindow} from './otioPictureSpeed';
import {maxSpeedClips, speedWindow} from './otioSpeed';
import {supportsDropFrame} from './xmemlTime';
import {validCutAudio, validCutMix} from './audioLevels';
import {sourceSpan} from './model';
import type {CutAudio, CutItem, CutKind, CutMedia, CutMix, CutTimeline, CutTrack, OtioReverseAnchor} from './model';
export type {OtioReverseAnchor} from './model';

export const OTIO_MAX_BYTES = 8 * 1024 * 1024;
export const OTIO_MAX_GAIN_POINTS = 50000;
const maxSeconds = 7 * 24 * 3600;
const epsilon = 1e-9;
type Node = Record<string, unknown>;

/** An unmarked negative scalar cannot establish which source frame starts playback. */
export class OtioReverseAnchorRequired extends Error {
  constructor() { super('otio.pictureReverseChoose'); this.name = 'OtioReverseAnchorRequired'; }
}
/** A selected convention can be corrected without retaining an invalid review. */
export class OtioReverseRangeError extends Error {
  constructor(message: string) { super(message); this.name = 'OtioReverseRangeError'; }
}

export function otioAudioWarnings(language: 'en' | 'de', warnings: string[]) {
  const notice = language === 'de'
    ? 'Clip-Pegel, Blenden, Spurpegel und Pegelautomation stehen in den CrispAudio-Metadaten. Andere OTIO-Programme können diese Angaben ignorieren oder entfernen. Mit einer Referenzmischung vergleichen.'
    : 'Clip gain, fades, track volume and gain automation use CrispAudio metadata. Other OTIO applications may ignore or remove these settings. Check playback against a reference mix.';
  const result = [...new Set([notice, ...warnings])];
  if (result.length > 64) result.splice(63, result.length, language === 'de' ? 'Weitere Hinweise ausgeblendet.' : 'Additional warnings omitted.');
  return result;
}

function isObject(value: unknown): value is Node {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Limit even unused metadata before JSON.parse can allocate a deeply nested tree.
function tooDeep(text: string): boolean {
  let depth = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === '\\') i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '[' || ch === '{')) {
      if (++depth > 64) return true;
    } else if (!quoted && (ch === ']' || ch === '}')) depth--;
  }
  return false;
}

/** URLs are inert identifiers. A selected OTIOZ can supply exact WAV clocks in memory. */
export function readOtio(
  text: string, language: 'en' | 'de' = 'en',
  packedAudio?: ReadonlyMap<string, {frames: number; channels: number; sampleRate: number}>,
  reverseAnchorChoice?: OtioReverseAnchor,
): CutTimeline {
  const tr = (en: string, de: string) => language === 'de' ? de : en;
  let context = '';
  function fail(en: string, de: string): never {
    throw new Error(context + tr(en, de));
  }
  function invalid(): never {
    return fail('Invalid OTIO timeline or field.', 'Ungültige OTIO-Timeline oder ungültiges Feld.');
  }
  function limit(): never {
    return fail('This timeline exceeds the import limits.', 'Diese Timeline überschreitet die Importgrenzen.');
  }
  function node(value: unknown, schema?: string): Node {
    if (!isObject(value) || (schema && value.OTIO_SCHEMA !== schema)) invalid();
    return value;
  }
  function array(value: unknown): unknown[] {
    if (!Array.isArray(value)) invalid();
    return value;
  }
  function string(value: unknown, fallback = '', max = 512): string {
    if (value == null) return fallback;
    if (typeof value !== 'string' || value.includes('\0')) invalid();
    if (value.length > max) limit();
    return value || fallback;
  }
  const warnings = new Set<string>();
  function warn(en: string, de: string) {
    if (warnings.size < 63) warnings.add(context + tr(en, de));
    else warnings.add(tr('Additional warnings omitted.', 'Weitere Hinweise ausgeblendet.'));
  }
  let audioClips = 0, mixTracks = 0, gainPoints = 0;
  function settingsV1(value: unknown) {
    if (value === undefined) return;
    const settings = node(value);
    if (typeof settings.version !== 'number' || !Number.isSafeInteger(settings.version) || settings.version <= 0) invalid();
    if (settings.version !== 1) {
      warn('Unsupported CrispAudio metadata version. Audio settings omitted.',
        'Unbekannte Version der CrispAudio-Metadaten. Toneinstellungen entfallen.');
      return;
    }
    return settings;
  }
  function seconds(value: unknown) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > maxSeconds) invalid();
    return value;
  }
  function readAudio(value: unknown, clip: CutItem): CutAudio | undefined {
    const data = settingsV1(value);
    if (!data) return;
    audioClips++;
    const offset = seconds(data.sourceOffset), duration = seconds(data.duration);
    const {gain, fadeInDuration, fadeOutDuration, fadeInCurve, fadeOutCurve} = data;
    const audio = {gain, fadeInDuration, fadeOutDuration, fadeInCurve, fadeOutCurve} as CutAudio;
    if (duration < epsilon || offset + duration > maxSeconds + epsilon || !validCutAudio(audio, duration)) invalid();
    // Fades are relative to the clip edges. An external trim can move an
    // edge inside a fade, in which case replaying that fade would be wrong.
    if ((audio.fadeInDuration || audio.fadeOutDuration) &&
        (Math.abs(offset - clip.sourceOffset) > epsilon || Math.abs(duration - clip.duration) > epsilon)) {
      warn('Source trim changed. Clip gain retained, stale fades omitted.',
        'Quellschnitt geändert. Clip-Pegel bleibt erhalten, veraltete Blenden entfallen.');
      return {...audio, fadeInDuration: 0, fadeOutDuration: 0, fadeInCurve: 'linear', fadeOutCurve: 'linear'};
    }
    return audio;
  }
  function readMix(value: unknown, clips: CutItem[]): CutMix | undefined {
    const data = settingsV1(value);
    if (!data) return;
    mixTracks++;
    const points = array(data.automation);
    gainPoints += points.length;
    if (gainPoints > OTIO_MAX_GAIN_POINTS) limit();
    const mix = {volume: data.volume, automation: points} as CutMix;
    if (!validCutMix(mix)) invalid();
    if (!points.length) {
      if (data.placements !== undefined) invalid();
      return mix;
    }
    // Absolute automation belongs to the original sequence positions. A
    // moved media package can change every URL without moving a single cut.
    const placements = array(data.placements);
    if (placements.length > 10000) limit();
    let changed = placements.length !== clips.length;
    for (const [i, raw] of placements.entries()) {
      const span = array(raw);
      if (span.length !== 3) invalid();
      const [start, offset, duration] = span.map(seconds);
      if (duration < epsilon || Math.max(start, offset) + duration > maxSeconds + epsilon) invalid();
      const clip = clips[i];
      if (!clip || Math.abs(start - clip.startTime) > epsilon || Math.abs(offset - clip.sourceOffset) > epsilon ||
          Math.abs(duration - clip.duration) > epsilon) changed = true;
    }
    if (!changed) return mix;
    warn('Edit timing changed. Track volume retained, stale gain automation omitted.',
      'Schnittzeiten geändert. Spurpegel bleibt erhalten, veraltete Pegelautomation entfällt.');
    return {volume: mix.volume, automation: []};
  }
  let speeds = 0, pictures = 0, freezes = 0, reverses = 0;
  const chargePicture = pictureBudget();
  const rates = new Map<Node, number>();
  function checkItem(item: Node, scope: 'Stack' | 'Track' | CutKind) {
    const isTrack = scope === 'Track', isStack = scope === 'Stack';
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') invalid();
    // Disabled gaps still occupy their declared interval and are already silent.
    if (item.enabled === false && !isTrack && item.OTIO_SCHEMA !== 'Gap.1') {
      fail('Disabled items cannot be imported.', 'Deaktivierte Elemente können nicht importiert werden.');
    }
    if ((isStack || isTrack) && item.source_range != null) {
      fail('Trimmed stacks or tracks are unsupported.', 'Getrimmte Stapel oder Spuren werden nicht unterstützt.');
    }
    const effects = array(item.effects ?? []);
    for (const effect of effects) {
      const fx = node(effect);
      const freeze = fx.OTIO_SCHEMA === 'FreezeFrame.1';
      if (freeze || fx.OTIO_SCHEMA === 'LinearTimeWarp.1') {
        if ((scope !== 'Audio' && scope !== 'Video') || (item.OTIO_SCHEMA !== 'Clip.1' && item.OTIO_SCHEMA !== 'Clip.2') ||
            item.source_range == null || effects.length !== 1 || (fx.enabled !== undefined && fx.enabled !== true) ||
            (fx.effect_name !== undefined && fx.effect_name !== (freeze ? 'FreezeFrame' : 'LinearTimeWarp')) ||
            (fx.metadata !== undefined && Object.keys(node(fx.metadata)).length !== 0) ||
            typeof fx.time_scalar !== 'number' || (freeze ? scope !== 'Video' || fx.time_scalar !== 0
              : !((fx.time_scalar >= .25 && fx.time_scalar <= 4) ||
                (scope === 'Video' && fx.time_scalar >= -4 && fx.time_scalar <= -.25))) ||
            Object.keys(fx).some(k => !['OTIO_SCHEMA', 'effect_name', 'name', 'metadata', 'enabled', 'time_scalar'].includes(k))) {
          if (freeze) fail('Use one enabled FreezeFrame on a picture clip with a zero scalar and an explicit source range.',
            'Für ein Standbild genau einen aktiven FreezeFrame-Effekt mit Faktor null und explizitem Quellbereich auf einem Videoclip verwenden.');
          fail('Use one enabled constant speed from 0.25× to 4× and an explicit source range. Picture also supports reverse from 0.25× to 4×.',
            'Nur eine aktive konstante Geschwindigkeit von 0,25× bis 4× mit explizitem Quellbereich ist zulässig. Bild unterstützt außerdem Rückwärtslauf von 0,25× bis 4×.');
        }
        if (scope === 'Video') pictures++;
        else speeds++;
        if (freeze) freezes++;
        if (fx.time_scalar < 0) {
          if (packedAudio) throw new Error('otio.otiozAudio');
          if (!reverseAnchor) throw new OtioReverseAnchorRequired();
          reverses++;
        }
        if (pictures + speeds > maxSpeedClips) limit();
        rates.set(item, fx.time_scalar);
        continue;
      }
      if (fx.OTIO_SCHEMA !== 'Effect.1' || fx.time_scalar !== undefined ||
          /speed|retime|time.?warp|freeze|time.?remap|reverse/i.test(string(fx.effect_name) + ' ' + string(fx.name))) {
        fail('Unsupported effect or speed change.', 'Nicht unterstützter Effekt oder Geschwindigkeitswechsel.');
      }
    }
    if (effects.length && !rates.has(item)) warn('Effects will be omitted.', 'Effekte werden ausgelassen.');
    if (!isStack && array(item.markers ?? []).length) {
      warn('Only timeline markers are imported.', 'Nur Timeline-Marker werden importiert.');
    }
    const data = node(node(item.metadata ?? {}).crispaudio ?? {});
    if (data.mix !== undefined && (!isTrack || item.kind !== 'Audio')) invalid();
    if (data.audio !== undefined && (scope !== 'Audio' || item.OTIO_SCHEMA === 'Gap.1')) invalid();
    return data;
  }
  function time(value: unknown) {
    const {rate, value: units} = node(value, 'RationalTime.1');
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 1 || rate > 1e9
      || typeof units !== 'number' || !Number.isFinite(units) || Math.abs(units / rate) > maxSeconds) {
      fail('Invalid time or rate.', 'Ungültige Zeit oder Rate.');
    }
    return {rate, units, seconds: units / rate};
  }
  function range(value: unknown, pointAllowed = false) {
    const raw = node(value, 'TimeRange.1');
    const start = time(raw.start_time);
    const duration = time(raw.duration);
    if (duration.seconds < 0 || (duration.seconds < epsilon && (!pointAllowed || duration.seconds !== 0))) {
      fail('Invalid duration.', 'Ungültige Dauer.');
    }
    return {start, duration: duration.seconds, rate: duration.rate};
  }

  if (text.length > OTIO_MAX_BYTES || new TextEncoder().encode(text).length > OTIO_MAX_BYTES || tooDeep(text)) limit();
  let parsed: unknown;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { fail('Invalid OTIO JSON.', 'Ungültiges OTIO-JSON.'); }
  const timeline = node(parsed, 'Timeline.1');
  const stack = node(timeline.tracks, 'Stack.1');
  checkItem(stack, 'Stack');
  const global = timeline.global_start_time == null ? undefined : time(timeline.global_start_time);
  if (global && global.seconds < 0) invalid();
  const result: CutTimeline = {
    name: string(timeline.name), globalStart: global?.seconds ?? 0, duration: 0,
    tracks: [], media: [], markers: [], warnings: [],
  };
  if (global && global.rate <= 120) result.frameRate = global.rate;
  function dropFlag(value: unknown, fps?: number) {
    if (value === undefined) return;
    if (typeof value !== 'boolean' || (value && !supportsDropFrame(fps))) invalid();
    return value;
  }
  const settings = node(node(timeline.metadata ?? {}).crispaudio ?? {});
  const validAnchor = (value: unknown): value is OtioReverseAnchor =>
    value === 'first-displayed-frame' || value === 'range-start';
  const storedAnchor = settings.picture_reverse_anchor;
  const storedReverses = settings.picture_reverse_clips;
  if ((reverseAnchorChoice !== undefined && !validAnchor(reverseAnchorChoice)) ||
      ((storedAnchor !== undefined || storedReverses !== undefined) &&
        (!validAnchor(storedAnchor) || typeof storedReverses !== 'number' ||
          !Number.isSafeInteger(storedReverses) || storedReverses < 1)) ||
      (storedAnchor !== undefined && reverseAnchorChoice !== undefined && storedAnchor !== reverseAnchorChoice)) {
    fail('Invalid or conflicting reverse picture convention. Check the OTIO source ranges and metadata.',
      'Ungültige oder widersprüchliche Zuordnung für Rückwärtsbilder. OTIO-Quellbereiche und Metadaten prüfen.');
  }
  const reverseAnchor = (storedAnchor as OtioReverseAnchor | undefined) ?? reverseAnchorChoice;
  result.dropFrame = dropFlag(settings.drop_frame, result.frameRate);
  const markers = array(stack.markers ?? []);
  if (markers.length > 2000) limit();
  for (const value of markers) {
    const marker = node(value);
    if (marker.OTIO_SCHEMA !== 'Marker.2' && marker.OTIO_SCHEMA !== 'Marker.3') {
      fail('Unsupported timeline marker.', 'Nicht unterstützter Timeline-Marker.');
    }
    const {start, duration} = range(marker.marked_range, true);
    if (start.seconds < 0 || start.seconds + duration > maxSeconds) invalid();
    result.markers.push({name: string(marker.name), start: start.seconds, duration});
  }

  const mediaByURL = new Map<string, CutMedia>();
  function mediaKey(ref: Node, kind: CutKind, clipName: string,
    available: ReturnType<typeof range> | undefined, clipRate: number, inferAudio = false) {
    const url = ref.OTIO_SCHEMA === 'ExternalReference.1' ? string(ref.target_url, '', 8192) : '';
    const data = node(node(ref.metadata ?? {}).crispaudio ?? {});
    const reel = string(data.reel) || undefined;
    const rate = available?.start.rate ?? clipRate;
    const sourceRate = data.source_rate ?? (rate <= 120 ? rate : undefined);
    if (sourceRate !== undefined && (typeof sourceRate !== 'number' || !Number.isFinite(sourceRate) ||
      sourceRate < 1 || sourceRate > 120)) invalid();
    const sourceDropFrame = dropFlag(data.drop_frame, sourceRate);
    const sourceStart = available?.start.seconds;
    function positive(value: unknown) {
      if (value === undefined) return;
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) invalid();
      return value;
    }
    const audioClock = rate >= 8000 ? rate : clipRate;
    const inferred = Number.isInteger(audioClock) && audioClock >= 8000 && audioClock <= 192000
      ? audioClock : undefined;
    const fields = kind === 'Audio'
      ? {sampleRate: positive(data.sample_rate) ?? (inferAudio ? inferred : undefined), channels: positive(data.channels)}
      : {width: positive(data.width), height: positive(data.height)};
    if (packedAudio) {
      // Check each occurrence before coalescing aliases. A later occurrence
      // can disagree with the first about the length of the same recording.
      if (kind !== 'Audio') throw new Error('otio.otiozAudio');
      const wav = packedAudio.get(url);
      if (!wav) throw new Error('otio.otiozReferences');
      if ((data.sample_rate !== undefined && data.sample_rate !== wav.sampleRate) ||
          (fields.channels !== undefined && fields.channels !== wav.channels) ||
          (available && Math.abs(available.duration - wav.frames / wav.sampleRate) > epsilon)) {
        throw new Error('otio.otiozMismatch');
      }
      // OTIO times can use a picture or project clock. Without an explicit
      // source sample rate, use the WAV header even for LinearTimeWarp.
      fields.sampleRate = wav.sampleRate;
      fields.channels = wav.channels;
    }
    // Treat ordinary cuts and speed effects on the same media as one
    // assignment. Infer a binding rate only when a speed effect needs one.
    const identityFields = kind === 'Audio' ? {...fields, sampleRate: fields.sampleRate ?? inferred} : fields;
    const identity = JSON.stringify([kind, url, sourceStart, sourceRate, sourceDropFrame, reel, identityFields]);
    const found = url && mediaByURL.get(identity);
    if (found) {
      if (fields.sampleRate !== undefined) found.sampleRate = fields.sampleRate;
      return found.key;
    }
    if (result.media.length >= 512) limit();
    const entry: CutMedia = {
      kind, name: string(ref.name, clipName), key: 'media-' + result.media.length,
      ...fields, sourceRate, sourceStart, sourceDropFrame, reel, duration: available?.duration,
    };
    if (url) {
      entry.url = url;
      mediaByURL.set(identity, entry);
    } else {
      // Missing references are distinct even if two offline clips share a name.
      warn('Assign media to the missing reference.', 'Fehlender Referenz ein Medium zuweisen.');
    }
    result.media.push(entry);
    return entry.key;
  }
  function reference(clip: Node) {
    let raw = clip.media_reference;
    if (clip.OTIO_SCHEMA === 'Clip.2') {
      const refs = node(clip.media_references);
      const key = clip.active_media_reference_key === undefined ? 'DEFAULT_MEDIA' : string(clip.active_media_reference_key);
      if (!key) invalid();
      if (!Object.hasOwn(refs, key)) fail('Missing active media reference.', 'Aktive Medienreferenz fehlt.');
      if (Object.keys(refs).length > 1) warn('Only the active media reference is used.', 'Nur die aktive Medienreferenz wird verwendet.');
      raw = refs[key];
    }
    const ref = node(raw);
    if (ref.OTIO_SCHEMA !== 'ExternalReference.1' && ref.OTIO_SCHEMA !== 'MissingReference.1') {
      fail('Unsupported media reference.', 'Nicht unterstützte Medienreferenz.');
    }
    return ref;
  }
  const tracks = array(stack.children);
  if (tracks.length > 128) limit();
  let itemCount = 0;
  for (const [index, value] of tracks.entries()) {
    const prefix = tr('Track ', 'Spur ') + (index + 1);
    context = prefix + ' · ';
    const item = node(value);
    if (item.OTIO_SCHEMA !== 'Track.1' || (item.kind !== 'Audio' && item.kind !== 'Video')) {
      fail('Expected a flat audio or video track.', 'Eine einfache Audio- oder Videospur wird erwartet.');
    }
    const trackData = checkItem(item, 'Track');
    const track: CutTrack = {
      kind: item.kind, name: string(item.name, prefix), enabled: item.enabled !== false, clips: [],
    };
    const children = array(item.children);
    itemCount += children.length;
    if (itemCount > 10000) limit();
    // Compensate for floating-point rounding when summing mixed-rate durations.
    let cursor = 0, residual = 0;
    for (const [position, childValue] of children.entries()) {
      context = prefix + tr(', item ', ', Element ') + (position + 1) + ' · ';
      const child = node(childValue);
      const metadata = checkItem(child, track.kind);
      let duration: number;
      if (child.OTIO_SCHEMA === 'Gap.1') {
        duration = range(child.source_range).duration;
      } else if (child.OTIO_SCHEMA === 'Clip.1' || child.OTIO_SCHEMA === 'Clip.2') {
        const ref = reference(child);
        const available = ref.available_range == null ? undefined : range(ref.available_range);
        const source = child.source_range == null ? available : range(child.source_range);
        if (!source) fail('Missing source range.', 'Quellbereich fehlt.');
        duration = source.duration;
        const origin = available?.start;
        // A camera timecode is a source clock, independent of the edit's global start.
        const sourceOffset = origin?.rate === source.start.rate
          ? (source.start.units - origin.units) / source.start.rate
          : source.start.seconds - (origin?.seconds ?? 0);
        const speed = rates.get(child);
        // Keep the internal interval ascending. The explicit document
        // convention determines whether its start names the high or low frame.
        const reverse = speed !== undefined && speed < 0;
        const offset = reverse && reverseAnchor === 'first-displayed-frame'
          ? (sourceOffset * source.rate - sourceSpan(duration, speed, source.rate) * source.rate + 1) / source.rate : sourceOffset;
        if (offset < -epsilon || offset + sourceSpan(duration, speed, source.rate) > (available?.duration ?? maxSeconds) + epsilon) {
          if (reverse) throw new OtioReverseRangeError(context + tr(
            'Cut lies outside the source media for this reverse convention. Check the first and last camera frames or choose the other convention.',
            'Der Schnitt liegt mit dieser Rückwärtszuordnung außerhalb des Quellmediums. Erstes und letztes Kamerabild prüfen oder die andere Zuordnung wählen.'));
          fail('Cut lies outside the source media.', 'Schnitt liegt außerhalb des Quellmediums.');
        }
        if (track.kind === 'Video' && result.frameRate === undefined && source.rate <= 120) result.frameRate = source.rate;
        const name = string(child.name, string(ref.name, 'Clip ' + (position + 1)));
        const key = mediaKey(ref, track.kind, name, available, source.rate, speed !== undefined);
        const clip: CutItem = {name, mediaKey: key, startTime: cursor, sourceOffset: Math.max(0, offset), duration};
        if (speed !== undefined) {
          if (metadata.link_group || array(stack.effects ?? []).length || array(item.effects ?? []).length) {
            fail('Unlink the speed clip and remove stack or track effects first.',
              'Verknüpfung des Tempo-Clips lösen und zuerst Stapel- oder Spureffekte entfernen.');
          }
          clip.speed = speed;
          const media = result.media.find(m => m.key === key)!;
          if (track.kind === 'Video') {
            if (!available || available.rate !== result.frameRate || available.start.rate !== result.frameRate ||
              source.rate !== result.frameRate || source.start.rate !== result.frameRate ||
              media.duration !== available.duration || ref.OTIO_SCHEMA !== 'ExternalReference.1' || !media.url) {
              fail('Picture speed needs a matching camera and sequence clock. Use audio speed only on audio tracks.',
                'Bildtempo erfordert gleiche Kamera- und Sequenzbildraten. Audiotempo nur auf Tonspuren verwenden.');
            }
            let span;
            try {
              span = pictureWindow(clip, media, result.frameRate);
              clip.duration = span.output / span.frameRate;
              clip.sourceOffset = span.offset / span.frameRate;
            } catch {
              if (reverse && storedAnchor === undefined) {
                // A different anchor can move the same whole-frame interval
                // inside the camera-prefix cap. Offer correction only if that
                // alternative itself passes the unchanged picture profile.
                const shift = sourceSpan(duration, speed, source.rate) - 1 / source.rate;
                let alternateFits = false;
                try {
                  pictureWindow({...clip, sourceOffset: offset + (reverseAnchor === 'first-displayed-frame' ? shift : -shift)},
                    media, result.frameRate);
                  alternateFits = true;
                } catch { /* Invalid grids and lengths remain ordinary refusals. */ }
                if (alternateFits) throw new OtioReverseRangeError(tr(
                  'This reverse convention places the cut beyond the supported camera range. Check the first and last camera frames or choose the other convention.',
                  'Diese Rückwärtszuordnung legt den Schnitt außerhalb des unterstützten Kamerabereichs. Erstes und letztes Kamerabild prüfen oder die andere Zuordnung wählen.'));
              }
              fail('Use whole frames at 24, 25, 30, 50, 60, 24000/1001, 30000/1001 or 60000/1001 fps. Use the first 216,000 camera frames and at most 3,600 input and 3,600 output frames per clip.',
                'Ganze Bilder bei 24, 25, 30, 50, 60, 24000/1001, 30000/1001 oder 60000/1001 fps verwenden. Die ersten 216.000 Kamerabilder und pro Clip höchstens 3.600 Eingabe- und 3.600 Ausgabebilder nutzen.');
            }
            if (!chargePicture(span)) {
              if (reverses && storedAnchor === undefined) throw new OtioReverseRangeError(tr(
                'Picture effects exceed the import limits of 14,400 frames across cuts or 432,000 frames scanned from the start of each file. Check the reverse convention or split the edit.',
                'Die Bildeffekte überschreiten die Importgrenzen von 14.400 Bildern über alle Schnitte oder 432.000 ab dem jeweiligen Dateianfang geprüften Bildern. Rückwärtszuordnung prüfen oder den Schnitt aufteilen.'));
              fail('Picture effects exceed the import limits of 14,400 frames across cuts or 432,000 frames scanned from the start of each file.',
                'Die Bildeffekte überschreiten die Importgrenzen von 14.400 Bildern über alle Schnitte oder 432.000 ab dem jeweiligen Dateianfang geprüften Bildern.');
            }
          } else try {
            // Subtracting two large file clocks can leave a few ULPs of
            // the original timestamps on an otherwise integral trim.
            const hz = media.sampleRate!;
            const absolute = Math.max(source.start.seconds, origin?.seconds ?? 0) * hz;
            const frames = offset * hz;
            const nearest = Math.round(frames);
            if (Math.abs(frames - nearest) <= Math.min(.00005, absolute * Number.EPSILON * 4)) {
              clip.sourceOffset = Math.max(0, nearest) / hz;
            }
            const span = speedWindow(clip, hz);
            clip.duration = span.output / media.sampleRate!;
            clip.sourceOffset = span.offset / media.sampleRate!;
          } catch {
            fail('Audio speed needs a known sample rate and whole sample positions and lengths for both ranges.',
              'Für Tempoänderungen sind eine bekannte Abtastrate sowie ganze Samplepositionen und -längen in beiden Bereichen nötig.');
          }
        }
        const audio = readAudio(metadata.audio, clip);
        if (audio) clip.audio = audio;
        const link = string(metadata.link_group);
        track.clips.push(link ? {...clip, linkGroup: link} : clip);
      } else {
        fail('Transitions, nested sequences and unknown items are unsupported.',
          'Übergänge, verschachtelte Sequenzen und unbekannte Elemente werden nicht unterstützt.');
      }
      const adjusted = duration - residual;
      const end = cursor + adjusted;
      residual = (end - cursor) - adjusted;
      cursor = end;
      if (cursor > maxSeconds) limit();
    }
    context = prefix + ' · ';
    const mix = readMix(trackData.mix, track.clips);
    if (mix) track.mix = mix;
    result.duration = Math.max(result.duration, cursor);
    result.tracks.push(track);
  }
  context = '';
  if (!result.media.length) fail('No audio or video clips found.', 'Keine Audio- oder Videoclips gefunden.');
  // Pure sound edits sometimes include an empty picture lane. A gap-only lane
  // contributes to the sequence extent without requiring a source video file.
  if (!result.media.some(m => m.kind === 'Video') && result.tracks.some(t => t.kind === 'Video')) {
    result.tracks = result.tracks.filter(t => t.kind !== 'Video');
    warn('Empty picture tracks omitted. Their timing is preserved.',
      'Leere Bildspuren entfallen. Ihre Dauer bleibt erhalten.');
  }
  const expected = settingsV1(settings.audio_settings);
  if (expected) {
    if (![expected.clips, expected.tracks, expected.points].every(n =>
      typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)) invalid();
    if (audioClips !== expected.clips || mixTracks !== expected.tracks || gainPoints !== expected.points) {
      warn('Audio metadata counts changed. Check for missing gain, fades or automation.',
        'Die Zahl der gespeicherten Audioeinstellungen hat sich geändert. Pegel, Blenden und Automation auf Vollständigkeit prüfen.');
    }
  }
  if (settings.audio_speed_clips !== undefined && settings.audio_speed_clips !== speeds) {
    fail('The number of audio speed effects changed. Check the returned edit before importing.',
      'Die Anzahl der Tempoeffekte hat sich geändert. Zurückgegebenen Schnitt vor dem Import prüfen.');
  }
  if (settings.picture_speed_clips !== undefined && settings.picture_speed_clips !== pictures) {
    fail('The number of picture speed effects changed. Check the returned edit before importing.',
      'Die Anzahl der Bildtempoeffekte hat sich geändert. Zurückgegebenen Schnitt vor dem Import prüfen.');
  }
  if (settings.picture_freeze_clips !== undefined && settings.picture_freeze_clips !== freezes) {
    fail('The number of freeze frames changed. Check the returned edit before importing.',
      'Die Anzahl der Standbilder hat sich geändert. Zurückgegebenen Schnitt vor dem Import prüfen.');
  }
  if (storedReverses !== undefined && storedReverses !== reverses) {
    fail('The number of reverse picture effects changed. Check the returned edit before importing.',
      'Die Anzahl der Rückwärtsbildeffekte hat sich geändert. Zurückgegebenen Schnitt vor dem Import prüfen.');
  }
  if (reverses) {
    result.pictureReverseAnchor = reverseAnchor;
    warn('Reverse picture uses the selected source-range convention from 0.25× to 4×. Review the first and last displayed camera frames. Sound continues independently.',
      'Rückwärtsbilder verwenden die gewählte Quellbereichszuordnung von 0,25× bis 4×. Erstes und letztes angezeigtes Kamerabild prüfen. Der Ton läuft unabhängig weiter.');
  }
  if (freezes) warn('Each freeze frame holds one camera frame for the full clip. Audio continues independently.',
    'Jedes Standbild zeigt ein Kamerabild für die gesamte Clipdauer. Der Ton läuft unabhängig weiter.');
  if (pictures) warn('Picture speed requires desktop FFmpeg and creates silent MP4 copies. Sound follows its own track.',
    'Bildtempo benötigt FFmpeg auf dem Desktop und erzeugt stumme MP4-Kopien. Ton folgt der eigenen Spur.');
  if (speeds) warn('Audio speed changes pitch. Apply creates separate PCM copies and retains the original recordings.',
    'Die Tonhöhe folgt dem Tempo. Beim Übernehmen entstehen eigene PCM-Kopien. Die Originalaufnahmen bleiben erhalten.');
  result.warnings = audioClips || mixTracks ? otioAudioWarnings(language, [...warnings]) : [...warnings];
  return result;
}
