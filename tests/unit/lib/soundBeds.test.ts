import {describe, expect, it} from 'vitest';
import {SOUND_BED_PRESETS, renderSoundBed, soundBedPreset} from '../../../src/lib/soundBeds';

function peak(left: Float32Array, right: Float32Array): number {
  let value = 0;
  for (let i = 0; i < left.length; i++) value = Math.max(value, Math.abs(left[i]), Math.abs(right[i]));
  return value;
}

describe('procedural sound beds', () => {
  it('ships at least two dozen unique curated presets', () => {
    expect(SOUND_BED_PRESETS.length).toBeGreaterThanOrEqual(24);
    expect(new Set(SOUND_BED_PRESETS.map((preset) => preset.id)).size).toBe(SOUND_BED_PRESETS.length);
    for (const preset of SOUND_BED_PRESETS) {
      expect(soundBedPreset(preset.id)).toBe(preset);
      expect(preset.name.length).toBeGreaterThan(1);
      expect(preset.tempo).toBeGreaterThanOrEqual(40);
      expect(preset.progression.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('is deterministic for a seed and varies musically with another seed', () => {
    const a = renderSoundBed({presetId: 'warm-teal', duration: 4, seed: 7});
    const b = renderSoundBed({presetId: 'warm-teal', duration: 4, seed: 7});
    const c = renderSoundBed({presetId: 'warm-teal', duration: 4, seed: 8});
    expect(a.left).toEqual(b.left);
    expect(a.right).toEqual(b.right);
    let difference = 0;
    for (let i = 0; i < a.left.length; i++) difference = Math.max(difference, Math.abs(a.left[i] - c.left[i]));
    expect(difference).toBeGreaterThan(0.001);
    expect(a.duration).toBe(4);
    expect(a.sampleRate).toBe(48000);
  });

  it('renders every preset as finite stereo audio with the requested exact length', () => {
    for (const preset of SOUND_BED_PRESETS) {
      const audio = renderSoundBed({presetId: preset.id, duration: 2, seed: 3});
      expect(audio.left.length).toBe(96000);
      expect(audio.right.length).toBe(96000);
      expect(peak(audio.left, audio.right)).toBeGreaterThan(0.15);
      expect(peak(audio.left, audio.right)).toBeLessThanOrEqual(0.57);
      for (let i = 0; i < 256; i++) {
        expect(Number.isFinite(audio.left[i * 200])).toBe(true);
        expect(Number.isFinite(audio.right[i * 200])).toBe(true);
      }
    }
  });

  it('applies key and tempo overrides and rejects invalid requests', () => {
    const d = renderSoundBed({presetId: 'crisp-open', duration: 3, seed: 1});
    const e = renderSoundBed({presetId: 'crisp-open', duration: 3, seed: 1, key: 'E', tempo: 132});
    expect(d.left).not.toEqual(e.left);
    expect(() => renderSoundBed({presetId: 'missing', duration: 3})).toThrow(/Unknown sound bed preset/);
    expect(() => renderSoundBed({presetId: 'warm-teal', duration: 1})).toThrow(/duration/);
    expect(() => renderSoundBed({presetId: 'warm-teal', duration: 3, key: 'H'})).toThrow(/key/);
    expect(() => renderSoundBed({presetId: 'warm-teal', duration: 3, tempo: 10})).toThrow(/tempo/);
  });
});
