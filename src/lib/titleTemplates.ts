import type {GraphicClip, PictureComposition, PictureKeyframe, TitlePreset, TitleStyle} from '../types/audio';
import {validTitle} from './graphics';

export type TitleMotion = 'left-right' | 'right-left' | 'fade' | 'none';
export interface TitleTemplate {
  id: string;
  name: string;
  description: string;
  style: TitleStyle;
  defaultDuration: number;
  defaultMotion: TitleMotion;
  kind?: 'text' | 'image';
  image?: string;
  band?: string;
  /** Saved user preset text, used when name and role are left empty. */
  text?: string;
  /** Saved user preset composition; overrides motion keyframes. */
  composition?: PictureComposition;
  /** Full-frame centred cards use `center`; lower thirds stay at the standard anchor. */
  layout?: 'lower-third' | 'center';
}
export interface TitleData {
  name: string;
  role: string;
  /** Optional per-instance style overrides; merged onto the template style. */
  style?: Partial<TitleStyle>;
  /** Optional placement overrides in frame fractions (-2..2). */
  x?: number;
  y?: number;
}

export interface TitleInstanceData {
  template: string;
  name?: string;
  role?: string;
  start: number;
  duration?: number;
  motion?: TitleMotion;
  style?: Partial<TitleStyle>;
  x?: number;
  y?: number;
}

function csvFields(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"' && quoted && line[index + 1] === '"') {
      current += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      fields.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  fields.push(current.trim());
  return fields;
}

/** Parse the spreadsheet-friendly instance list used by `titles batch`. */
export function parseTitleCsv(text: string): TitleInstanceData[] {
  const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0);
  const header = lines.shift()?.replace(/^\u{feff}/u, '');
  if (!header) throw new Error('Title CSV is empty');
  const columns = csvFields(header).map(column => column.toLowerCase());
  const index = (name: string) => columns.indexOf(name);
  const template = index('template');
  if (template < 0) throw new Error('Title CSV needs a template column');
  const name = index('name');
  const role = index('role');
  const start = index('start');
  const duration = index('duration');
  const motion = index('motion');
  const get = (fields: string[], position: number) => (position >= 0 ? fields[position] ?? '' : '');
  return lines.map((line, lineIndex) => {
    const fields = csvFields(line);
    const templateId = get(fields, template).trim();
    if (!templateId) throw new Error(`Title CSV line ${lineIndex + 2} has no template`);
    const startValue = get(fields, start).trim();
    const durationValue = get(fields, duration).trim();
    const startTime = startValue ? Number(startValue) : 0;
    const durationTime = durationValue ? Number(durationValue) : 0;
    if (!Number.isFinite(startTime)) throw new Error(`Title CSV line ${lineIndex + 2} has an invalid start`);
    if (!Number.isFinite(durationTime)) throw new Error(`Title CSV line ${lineIndex + 2} has an invalid duration`);
    const motionValue = get(fields, motion).trim() as TitleMotion;
    return {
      template: templateId,
      name: get(fields, name),
      role: get(fields, role),
      start: startTime,
      duration: durationTime || undefined,
      motion: motionValue || undefined,
    };
  });
}

const style = (color: string, background: string, opacity: number, slant: number): TitleStyle => ({
  font: 'Arial',
  size: 0.038,
  align: 'left',
  color,
  background,
  backgroundOpacity: opacity,
  boxWidth: slant > 0 ? 0.68 : 0.62,
  lineHeight: 1.25,
  slant,
});

export const TITLE_TEMPLATES: TitleTemplate[] = [
  {
    id: 'lower-third',
    name: 'Lower third',
    description: 'Dark box with white text',
    style: style('#ffffff', '#111827', 0.92, 0),
    defaultDuration: 6,
    defaultMotion: 'left-right',
    layout: 'lower-third',
  },
  {
    id: 'light',
    name: 'Light',
    description: 'Light box with dark text',
    style: style('#111827', '#f4efe6', 0.94, 0),
    defaultDuration: 6,
    defaultMotion: 'left-right',
    layout: 'lower-third',
  },
  {
    id: 'accent',
    name: 'Accent',
    description: 'High-contrast accent box',
    style: style('#ffffff', '#0f6e5c', 0.94, 0),
    defaultDuration: 6,
    defaultMotion: 'left-right',
    layout: 'lower-third',
  },
  {
    id: 'diagonal',
    name: 'Diagonal',
    description: 'Light box with a diagonal cut',
    style: style('#111827', '#f4efe6', 0.96, 0.12),
    defaultDuration: 6,
    defaultMotion: 'left-right',
    layout: 'lower-third',
  },
  {
    id: 'title-card',
    name: 'Title card',
    description: 'Centred full-frame title card with a dark teal panel',
    style: {
      font: 'Avenir Next',
      size: 0.065,
      align: 'center',
      color: '#ffffff',
      background: '#0b2b2b',
      backgroundOpacity: 0.94,
      boxWidth: 0.78,
      lineHeight: 1.3,
      slant: 0,
    },
    defaultDuration: 4,
    defaultMotion: 'fade',
    layout: 'center',
  },
  {
    id: 'outro',
    name: 'Outro card',
    description: 'Centred closing card with accent colour',
    style: {
      font: 'Avenir Next',
      size: 0.052,
      align: 'center',
      color: '#ffffff',
      background: '#0f6e5c',
      backgroundOpacity: 0.94,
      boxWidth: 0.74,
      lineHeight: 1.3,
      slant: 0,
    },
    defaultDuration: 4.5,
    defaultMotion: 'fade',
    layout: 'center',
  },
];

/** Turn a project-level user preset into a pickable template. */
export function presetTemplate(preset: TitlePreset): TitleTemplate {
  return {
    id: `preset:${preset.id}`,
    name: preset.name,
    description: 'User preset',
    style: preset.style,
    defaultDuration: preset.duration,
    defaultMotion: 'none',
    kind: 'text',
    text: preset.text,
    composition: preset.composition,
  };
}

export function titleTemplate(id: string): TitleTemplate | undefined {
  return TITLE_TEMPLATES.find(template => template.id === id);
}

const keyframe = (time: number, x: number, y: number, opacity: number, easing?: PictureKeyframe['easing']): PictureKeyframe => ({
  time,
  x,
  y,
  scale: 1,
  rotation: 0,
  opacity,
  ...(easing ? {easing} : {}),
});

function composition(
  motion: TitleMotion,
  duration: number,
  layout: TitleTemplate['layout'] = 'lower-third',
  xOverride?: number,
  yOverride?: number,
): PictureComposition {
  const [defaultX, defaultY] = layout === 'center' ? [0, 0] : [-0.14, 0.33];
  const baseX = xOverride ?? defaultX;
  const baseY = yOverride ?? defaultY;
  if (!Number.isFinite(baseX) || Math.abs(baseX) > 2 || !Number.isFinite(baseY) || Math.abs(baseY) > 2) {
    throw new Error('Invalid title position');
  }
  const inEnd = Math.min(0.8, duration * 0.4);
  const outStart = Math.max(inEnd, duration - 0.6);
  let keyframes: PictureKeyframe[] = [];
  if (motion === 'left-right' || motion === 'right-left') {
    const from = motion === 'left-right' ? -1.1 : 1.1;
    const to = motion === 'left-right' ? 1.1 : -1.1;
    keyframes = [
      keyframe(0, from, baseY, 1, 'ease-out'),
      keyframe(inEnd, baseX, baseY, 1),
      keyframe(outStart, baseX, baseY, 1),
      keyframe(duration, to, baseY, 1, 'ease-in'),
    ];
  } else if (motion === 'fade') {
    keyframes = [
      keyframe(0, baseX, baseY, 0, 'ease-out'),
      keyframe(inEnd, baseX, baseY, 1),
      keyframe(outStart, baseX, baseY, 1),
      keyframe(duration, baseX, baseY, 0, 'ease-in'),
    ];
  }
  return {
    x: baseX,
    y: baseY,
    scale: 1,
    rotation: 0,
    opacity: 1,
    crop: {left: 0, top: 0, right: 0, bottom: 0},
    fillCrop: false,
    keyframes,
  };
}

function imageComposition(motion: TitleMotion, duration: number): PictureComposition {
  const inEnd = Math.min(0.8, duration * 0.4);
  const outStart = Math.max(inEnd, duration - 0.6);
  let keyframes: PictureKeyframe[] = [];
  if (motion === 'left-right' || motion === 'right-left') {
    const from = motion === 'left-right' ? -1.1 : 1.1;
    const to = motion === 'left-right' ? 1.1 : -1.1;
    keyframes = [
      keyframe(0, from, 0, 1, 'ease-out'),
      keyframe(inEnd, 0, 0, 1),
      keyframe(outStart, 0, 0, 1),
      keyframe(duration, to, 0, 1, 'ease-in'),
    ];
  } else if (motion === 'fade') {
    keyframes = [
      keyframe(0, 0, 0, 0, 'ease-out'),
      keyframe(inEnd, 0, 0, 1),
      keyframe(outStart, 0, 0, 1),
      keyframe(duration, 0, 0, 0, 'ease-in'),
    ];
  }
  return {
    x: 0,
    y: 0,
    scale: 1,
    rotation: 0,
    opacity: 1,
    crop: {left: 0, top: 0, right: 0, bottom: 0},
    fillCrop: false,
    keyframes,
  };
}

function scaledComposition(composition: PictureComposition, duration: number, base: number): PictureComposition {
  if (!composition.keyframes?.length || !Number.isFinite(base) || base <= 0 || duration === base) return composition;
  return {...composition, keyframes: composition.keyframes.map(point => ({...point, time: point.time * duration / base}))};
}

function textClip(template: TitleTemplate, data: TitleData, start: number, duration: number, motion: TitleMotion, id: string): GraphicClip {
  const name = data.name.trim();
  const role = data.role.trim();
  const style = data.style ? {...template.style, ...data.style} : template.style;
  if (!validTitle(style)) throw new Error('Invalid title style override');
  return {
    id,
    type: 'title',
    name: template.name,
    startTime: start,
    duration,
    text: name && role ? `${name}\n${role}` : name || role || template.text || 'Name\nFunktion',
    style,
    composition: template.composition ? scaledComposition(template.composition, duration, template.defaultDuration) : composition(motion, duration, template.layout, data.x, data.y),
  };
}

/** Resolve a template to one text clip or a packaged band image + text pair. */
export function renderTitleClips(
  template: TitleTemplate,
  data: TitleData,
  start: number,
  duration: number,
  motion: TitleMotion,
  id = crypto.randomUUID(),
): GraphicClip[] {
  if (!Number.isFinite(start) || start < 0) throw new Error('Invalid title start');
  const length = Number.isFinite(duration) && duration > 0 ? duration : template.defaultDuration;
  const clips: GraphicClip[] = [];
  if (template.kind === 'image' && template.image) {
    clips.push({
      id: `${id}-band`,
      type: 'image',
      name: `${template.name} band`,
      startTime: start,
      duration: length,
      path: template.image,
      composition: imageComposition(motion, length),
    });
  } else if (template.kind === 'image') {
    throw new Error('Image title template is missing its band image');
  }
  clips.push(textClip(template, data, start, length, motion, id));
  return clips;
}

export function renderTitleClip(
  templateId: string,
  data: TitleData,
  start: number,
  duration: number,
  motion: TitleMotion,
  id = crypto.randomUUID(),
): GraphicClip {
  const template = titleTemplate(templateId);
  if (!template) throw new Error('Unknown title template');
  if (!Number.isFinite(start) || start < 0) throw new Error('Invalid title start');
  const length = Number.isFinite(duration) && duration > 0 ? duration : template.defaultDuration;
  return textClip(template, data, start, length, motion, id);
}
