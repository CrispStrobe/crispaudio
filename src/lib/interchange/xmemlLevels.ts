import { children } from './xmlPreflight';

// FCP 7 Audio Levels uses linear amplitude. This is the upper bound found
// in the Premiere interchange profile, including the rounded +12 dB value.
// https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/Topics/Topics.html
// https://studio.blender.org/blog/opentimelineio-in-blender/
export const maxXmlLevel = 3.98109;

export function xmlLevel(gain: number) {
  if (gain === 1 || gain > maxXmlLevel) return '';
  return '<filter><effect><name>Audio Levels</name><effectid>audiolevels</effectid>' +
    '<effectcategory>audiolevels</effectcategory><effecttype>audiolevels</effecttype><mediatype>audio</mediatype>' +
    '<parameter><parameterid>level</parameterid><name>Level</name><valuemin>0</valuemin>' +
    `<valuemax>${maxXmlLevel}</valuemax><value>${gain}</value></parameter></effect></filter>`;
}

// An enabled, full-clip effect with a single scalar parameter. Avoid taking
// the fallback <value> of a keyed, ranged or otherwise customized filter.
function fields(parent: Element, allowed: string[]) {
  // Permit interchange identifiers and Premiere's author label only. An
  // unfamiliar enabled/bypass attribute must never turn a gain back on.
  for (const attribute of parent.attributes) {
    if (attribute.name !== 'id' && attribute.name !== 'authoringApp') return;
  }
  const values = new Map<string, string>();
  for (const node of children(parent)) {
    const tag = node.tagName;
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

export function readXmlLevel(filter: Element, warn: (en: string, de: string) => void) {
  const effect = children(filter, 'effect')[0];
  const parameter = children(effect, 'parameter')[0];
  const f = fields(filter, ['effect', 'enabled']);
  const e = fields(effect, ['effectid', 'name', 'effecttype', 'effectcategory', 'mediatype', 'parameter', 'pproBypass']);
  const p = parameter && fields(parameter, ['name', 'parameterid', 'valuemin', 'valuemax', 'value']);
  const level = scalar(p?.get('value') ?? '');
  const min = scalar(p?.get('valuemin') ?? '0'), max = scalar(p?.get('valuemax') ?? String(maxXmlLevel));
  if (filter.querySelector('keyframe')) {
    warn('Keyframed clip gain is omitted.', 'Clip-Pegel mit Keyframes entfällt.');
  } else if (/^(false|0)$/i.test(f?.get('enabled') ?? '') || /^(true|1)$/i.test(e?.get('pproBypass') ?? '')) {
    warn('Bypassed clip gain is omitted.', 'Deaktivierter Clip-Pegel entfällt.');
  } else if (f && e && p && /^(true|1)$/i.test(f.get('enabled') ?? 'true') &&
      /^(false|0)$/i.test(e.get('pproBypass') ?? 'false') &&
      (e.get('mediatype') ?? 'audio') === 'audio' && ['audiolevels', 'filter'].includes(e.get('effecttype') ?? 'audiolevels') &&
      p.get('parameterid') === 'level' && min === 0 && max > 0 && max <= 4 && level >= min && level <= Math.min(max, maxXmlLevel)) {
    return level;
  } else {
    warn('Unsupported Audio Levels filter. Clip gain is omitted.',
      'Nicht unterstützter Audio-Levels-Filter. Der Clip-Pegel entfällt.');
  }
}
