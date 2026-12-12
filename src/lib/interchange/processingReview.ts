import type {AudioSegment, EffectConfig, NativeEffect, TimelineProject, TimelineTrack} from '../../types/audio';
import type {AafLevels} from './aaf';
import {validCutMix} from './audioLevels';
import type {CutTimeline} from './model';
import {maxXmlLevel} from './xmemlLevels';

export type ProcessingFormat = 'otioz1' | 'otioz2' | 'hierarchy' | 'Clip.1' | 'Clip.2' | 'xmeml' | 'fcpxml' | 'edl' | 'aaf';
export const activeRack = (effects?: EffectConfig[]) => !!effects?.some(e => e.enabled);
export const clipNeedsRender = (c: AudioSegment) => activeRack(c.effects) ||
  Math.max(c.fadeInDuration ?? 0, c.fadeOutDuration ?? 0) > c.duration + 1e-9;
// AAF's editable gain operation can describe disjoint linear edges only.
export function aafRenderFade(c: Pick<AudioSegment, 'fadeInDuration' | 'fadeOutDuration' | 'fadeInCurve' | 'fadeOutCurve' | 'duration'>) {
  const a = c.fadeInDuration ?? 0, b = c.fadeOutDuration ?? 0;
  return a + b > c.duration + 1e-9 || (a > 0 && (c.fadeInCurve ?? 'linear') !== 'linear')
    || (b > 0 && (c.fadeOutCurve ?? 'linear') !== 'linear');
}
export const trackNeedsRender = (t: TimelineTrack) => !!(activeRack(t.effects) || t.pan || t.panAutomation?.length ||
  t.fadeInDuration || t.fadeOutDuration || t.ducking || t.sends?.length || (t.output && t.output !== 'master'));

export type SelectiveTarget = 'otioz' | 'aaf' | 'otio' | 'fcpxml' | 'xmeml';

// A loose OTIO reader need not understand our private level metadata.
// Render XML automation by default. Selective delivery can opt into
// editable keys after checking each voice, trim, gain and clock.
export function printClip(c: AudioSegment, target: SelectiveTarget) {
  if (clipNeedsRender(c)) return true;
  const fades = !!(c.fadeInDuration || c.fadeOutDuration);
  if (target === 'otio') return fades || c.gain !== 1;
  if (target === 'xmeml') return fades || c.gain > maxXmlLevel;
  return (target === 'aaf' || target === 'fcpxml') && aafRenderFade(c);
}

export function printTrack(t: TimelineTrack, target: SelectiveTarget) {
  if (trackNeedsRender(t)) return true;
  if (target === 'otioz' || target === 'aaf') return false;
  if (t.automation?.length) return true;
  if (target === 'otio') return t.volume !== 1;
  // A rendered voice already owns its input gain. Keep a static fader
  // editable unless any resulting XML clip level would be out of range.
  const limit = target === 'xmeml' ? maxXmlLevel : 4;
  return t.segments.some(c => t.volume * (printClip(c, target) ? 1 : c.gain) > limit);
}

export function selectiveBlock(project: TimelineProject) {
  if (activeRack(project.masterEffects) || (project.masterVolume ?? 1) !== 1 || project.outputLimiter?.enabled)
    return 'otio.selectiveMaster';
  const native = (rack?: NativeEffect[]) => rack?.some(fx => fx.enabled);
  if (native(project.nativeEffects) || project.tracks.some(t =>
      native(t.nativeEffects) || t.segments.some(c => native(c.nativeEffects)))) return 'otio.selectiveNative';
  if (project.tracks.some(t => t.solo)) return 'otio.selectiveSolo';
  if (project.tracks.some(t => !validCutMix({volume: t.volume ?? 1, automation: t.automation ?? []})))
    return 'otio.invalidLevels';
}

type Status = 'omitted' | 'rendered' | 'metadata' | 'changed' | 'blocked';
export interface ProcessingFinding {
  track?: number;
  clip?: number;
  status: Status;
  detail: string;
}

/** Export-review ordinals are one-based, independent of repeated names and paths.
 * Read the actual projected xmeml lanes after dissolve matching, never count a
 * fade already owned by a transition as an independent loss. */
export function processingReview(
  project: TimelineProject, format: ProcessingFormat, language: 'en' | 'de',
  mode: AafLevels = 'separate', originals = false, xml?: CutTimeline,
) {
  const findings: ProcessingFinding[] = [];
  const tr = (en: string, de: string) => language === 'de' ? de : en;
  let canRender = false;
  if (format === 'edl') {
    if (project.tracks.some(t => t.segments.length)) findings.push({
      status: 'omitted', detail: tr('All audio. Choose an audio interchange format.', 'Gesamter Ton. Ein Format mit Audio wählen.'),
    });
    return {findings, canRender};
  }
  const otio = format === 'Clip.1' || format === 'Clip.2' || format === 'otioz1' || format === 'otioz2';
  const aaf = format === 'aaf', dry = aaf && mode === 'dry';
  const target: SelectiveTarget | undefined = format === 'Clip.1' || format === 'Clip.2' ? 'otio'
    : format === 'otioz1' || format === 'otioz2' ? 'otioz' : format === 'hierarchy' || dry ? undefined : format;
  const levels = format === 'xmeml' || format === 'fcpxml' || dry;
  function effects(rack: EffectConfig[] | undefined, native: NativeEffect[] | undefined, track?: number, clip?: number) {
    const types = rack?.filter(fx => fx.enabled).map(fx => fx.type);
    if (types?.length) findings.push({track, clip, status: 'omitted',
      detail: tr('Effects', 'Effekte') + ' · ' + types.join(', ')});
    if (native?.some(fx => fx.enabled && !fx.bypass)) findings.push({track, clip, status: 'omitted',
      detail: tr('Native plug-ins', 'Native Plug-ins')});
  }
  effects(project.masterEffects, project.nativeEffects);
  if ((project.masterVolume ?? 1) !== 1) findings.push({status: 'omitted', detail: tr('Master gain', 'Master-Pegel')});
  if (project.outputLimiter?.enabled) findings.push({status: 'omitted', detail: tr('Output limiter', 'Ausgangs-Limiter')});

  project.tracks.forEach((t, i) => {
    const track = i + 1;
    const add = (status: Status, detail: string, clip?: number) => findings.push({track, clip, status, detail});
    if (t.solo) add('omitted', tr('Solo audition', 'Solo-Abhören'));
    if (aaf && t.muted) {
      add('omitted', tr('Muted track', 'Stummgeschaltete Spur'));
      return;
    }
    if (t.kind !== 'bus' && !t.segments.length) return;
    if (t.kind === 'bus') add('omitted', tr('Bus and its mix', 'Bus und seine Mischung'));
    effects(t.effects, t.nativeEffects, track);
    if (t.pan || t.panAutomation?.length) add('omitted', tr('Pan and pan automation', 'Panorama und Panorama-Automation'));
    if (t.fadeInDuration || t.fadeOutDuration) add('omitted', tr('Track fades', 'Spurblenden'));
    if (t.ducking) add('omitted', 'Ducking');
    if (t.sends?.length || (t.output && t.output !== 'master')) add('omitted', tr('Sends and routing', 'Sends und Signalwege'));
    if (t.kind === 'bus') return;
    const eligible = target && (!t.muted || target === 'otioz');
    canRender ||= !!(eligible && printTrack(t, target));
    if ((t.volume ?? 1) !== 1 || t.automation?.length) {
      const valid = validCutMix({volume: t.volume ?? 1, automation: t.automation ?? []});
      if (!valid || levels || otio)
        add(levels || !valid ? 'omitted' : 'metadata',
          tr('Track level and gain automation', 'Spurpegel und Pegelautomation'));
      if (aaf && !dry && t.automation?.some(p => p.curve === 'step' || p.shapeReview))
        add('changed', tr('Linear points replace steps and curve notes', 'Lineare Punkte ersetzen Stufen und Kurvenhinweise'));
      if (aaf && mode === 'combined' && t.automation?.length && t.volume !== 1)
        add('changed', tr('Track volume folds into automation', 'Spurpegel wird in die Automation eingerechnet'));
    }
    t.segments.forEach((c, j) => {
      const clip = j + 1;
      canRender ||= !!(eligible && printClip(c, target));
      effects(c.effects, c.nativeEffects, track, clip);
      if (c.retime && !(otio && originals)) add('rendered', tr('Speed in source WAV', 'Tempo in der Quell-WAV'), clip);
      if (c.gain !== 1 && (dry || otio || (format === 'xmeml' && c.gain > maxXmlLevel)))
        add(otio ? 'metadata' : 'omitted', tr('Clip gain', 'Clip-Pegel'), clip);
      const a = c.fadeInDuration ?? 0, b = c.fadeOutDuration ?? 0;
      if (!a && !b) return;
      const detail = tr('Clip fades', 'Clip-Blenden');
      if (Math.max(a, b) > c.duration + 1e-9)
        add('omitted', tr('Fade exceeds trim', 'Blende länger als Clip'), clip);
      else if (otio) add('metadata', detail, clip);
      else if (dry || (format !== 'xmeml' && (a + b > c.duration + 1e-9 ||
          (a && c.fadeInCurve !== 'linear') || (b && c.fadeOutCurve !== 'linear'))))
        add(aaf && !dry ? 'blocked' : 'omitted', detail, clip);
    });
  });
  if (format === 'xmeml') xml?.tracks.filter(t => t.kind === 'Audio').forEach((t, i) => {
    t.clips.forEach((c, j) => {
      if (c.audio?.fadeInDuration || c.audio?.fadeOutDuration) findings.push({status: 'omitted',
        detail: tr('Independent fade on output audio lane ', 'Separate Blende auf Ausgabe-Tonspur ') + (i + 1) +
          ' · Clip ' + (j + 1)});
    });
  });
  return {findings, canRender: canRender && !originals,
    block: selectiveBlock(project)};
}
