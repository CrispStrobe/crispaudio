import type { GainPoint } from '../../types/audio';
import { validCutMix } from './audioLevels';
import { children } from './xmlPreflight';

// FCP 7 Audio Levels uses linear amplitude. This is the upper bound found
// in the Premiere interchange profile, including the rounded +12 dB value.
// https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/Topics/Topics.html
// https://studio.blender.org/blog/opentimelineio-in-blender/
export const maxXmlLevel = 3.98109;

function filter(data: string) {
  return '<filter><effect><name>Audio Levels</name><effectid>audiolevels</effectid>' +
    '<effectcategory>audiolevels</effectcategory><effecttype>audiolevels</effecttype><mediatype>audio</mediatype>' +
    '<parameter><parameterid>level</parameterid><name>Level</name><valuemin>0</valuemin>' +
    `<valuemax>${maxXmlLevel}</valuemax>${data}</parameter></effect></filter>`;
}

export function xmlLevel(gain: number) {
  if (gain === 1 || gain > maxXmlLevel) return '';
  return filter(`<value>${gain}</value>`);
}

// Audio Levels uses the clipitem's source frames, not the sequence position
// or reel timecode. Unshaped keys only. A step requires a separate edit.
// https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/Elements/Elements.html
interface Window {from: number; to: number; rate: number; start: number}

export function xmlGainKeys(points: GainPoint[], {from, to, rate, start}: Window) {
  if (!validCutMix({volume: 1, automation: points}) || points.length < 2) return;
  let previous = from - 1, data = '';
  for (const [i, p] of points.entries()) {
    const when = from + Math.round((p.time - start) * rate);
    if (p.value > maxXmlLevel || p.curve === 'step' || p.shapeReview ||
        when <= previous || when > to || (!i && when !== from) ||
        Math.abs((when - from) / rate - (p.time - start)) > 1e-9) return;
    previous = when;
    data += `<keyframe><when>${when}</when><value>${p.value}</value></keyframe>`;
  }
  if (previous === to) return filter(data);
}

// A single scalar or one complete sequence of keys. Never use the fallback
// <value> of a keyed, ranged or otherwise customized filter.
function fields(parent: Element, allowed: string[], keys?: Element[]) {
  // Permit interchange identifiers and Premiere's author label only. An
  // unfamiliar enabled/bypass attribute must never turn a gain back on.
  for (const attribute of parent.attributes) {
    if (attribute.name !== 'id' && attribute.name !== 'authoringApp') return;
  }
  const values = new Map<string, string>();
  for (const node of children(parent)) {
    const tag = node.tagName;
    if (keys && tag === 'keyframe') {
      keys.push(node);
      continue;
    }
    if (!allowed.includes(tag) || values.has(tag)) return;
    if (tag === 'effect' || tag === 'parameter') values.set(tag, '');
    else {
      if (node.firstElementChild || node.hasAttributes() || node.textContent.length > 512) return;
      values.set(tag, node.textContent.trim());
    }
  }
  return values;
}

function scalar(raw: string) {
  if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) return NaN;
  const value = Number(raw);
  // A nonzero mantissa must not underflow to a mute.
  return !value && /[1-9]/.test(raw.split(/[eE]/)[0]) ? NaN : value;
}

function readKeys(keys: Element[], max: number, {from, to, rate, start}: Window) {
  if (keys.length < 2 || keys.length > 10000) return;
  const points: GainPoint[] = [];
  let previous = from - 1;
  for (const key of keys) {
    const pair = fields(key, ['when', 'value']);
    const raw = pair?.get('when') ?? '';
    const when = Number(raw), value = scalar(pair?.get('value') ?? '');
    if (key.hasAttributes() || !/^\d+$/.test(raw) || when <= previous || when > to ||
        (!points.length && when !== from) || !(value >= 0 && value <= max)) return;
    previous = when;
    points.push({time: start + (when - from) / rate, value});
  }
  if (previous === to) return points;
}

export function readXmlLevel(filter: Element, warn: (en: string, de: string) => void, window?: Window) {
  const effect = children(filter, 'effect')[0];
  const parameter = children(effect, 'parameter')[0];
  const f = fields(filter, ['effect', 'enabled']);
  const e = fields(effect, ['effectid', 'name', 'effecttype', 'effectcategory', 'mediatype', 'parameter', 'pproBypass']);
  const keys: Element[] = [];
  const p = parameter && fields(parameter, ['name', 'parameterid', 'valuemin', 'valuemax', 'value'], keys);
  const level = scalar(p?.get('value') ?? '');
  const min = scalar(p?.get('valuemin') ?? '0'), max = scalar(p?.get('valuemax') ?? String(maxXmlLevel));
  if (/^(false|0)$/i.test(f?.get('enabled') ?? '') || /^(true|1)$/i.test(e?.get('pproBypass') ?? '')) {
    warn('Bypassed clip gain is omitted.', 'Deaktivierter Clip-Pegel entfällt.');
    return;
  }
  const active = f && e && p && /^(true|1)$/i.test(f.get('enabled') ?? 'true') &&
      /^(false|0)$/i.test(e.get('pproBypass') ?? 'false') &&
      (e.get('mediatype') ?? 'audio') === 'audio' && ['audiolevels', 'filter'].includes(e.get('effecttype') ?? 'audiolevels') &&
      p.get('parameterid') === 'level' && min === 0 && max > 0 && max <= 4;
  if (filter.querySelector('keyframe')) {
    const points = active && window && !p.has('value') && readKeys(keys, Math.min(max, maxXmlLevel), window);
    if (points) return points;
    warn('Keyframed clip gain is omitted. Check the level and any silent passages.',
      'Clip-Pegel mit Keyframes entfällt. Pegel und stumme Abschnitte prüfen.');
  } else if (active && level >= min && level <= Math.min(max, maxXmlLevel)) {
    return level;
  } else {
    warn('Unsupported Audio Levels filter. Clip gain is omitted.',
      'Nicht unterstützter Audio-Levels-Filter. Der Clip-Pegel entfällt.');
  }
}
