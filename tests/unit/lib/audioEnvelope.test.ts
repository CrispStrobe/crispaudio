import {expect, it, vi} from 'vitest';
import {scheduleEnvelope} from '../../../src/lib/audioEnvelope';

function gain() {
  const curves: {values: Float32Array; from: number; end: number}[] = [];
  const control = {
    value: 1,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    setValueCurveAtTime(values: Float32Array, from: number, span: number) {
      expect(span).toBeGreaterThan(0);
      expect(from).toBeGreaterThanOrEqual(curves.at(-1)?.end ?? 0);
      curves.push({values, from, end: from + span});
    },
  };
  return {param: control as unknown as AudioParam, control, curves};
}

it('starts a newly allocated fade node at the intended level even a fraction past the source clock', () => {
  const {param, control, curves} = gain();
  const start = .04387755102040817;
  expect(start * 44100).toBeGreaterThan(1935);
  scheduleEnvelope(param, start, 0, 2, .001, .01, 'exponential', 'scurve');
  expect(control.value).toBe(0);
  expect(curves).toHaveLength(2);
  const [head, tail] = curves.map(c => c.values);
  expect(head[0]).toBe(0);
  expect(head[(head.length - 1) / 2]).toBeCloseTo(Math.expm1(3) / Math.expm1(6), 7);
  expect(head.at(-1)).toBe(1);
  expect(tail[(tail.length - 1) / 4]).toBeCloseTo(.84375, 7);
  expect(tail.at(-1)).toBe(0);
});

it('resumes at the product of both fades and keeps their curvature across the overlap', () => {
  const {param, control, curves} = gain();
  scheduleEnvelope(param, 10, .5, 1, .75, .75, 'linear', 'linear');
  expect(control.value).toBeCloseTo(4 / 9, 10);
  expect(curves).toHaveLength(1);
  const [{values, from, end}] = curves;
  expect([from, end]).toEqual([10, 10.25]);
  expect(values[0]).toBeCloseTo(4 / 9, 7);
  expect(values[(values.length - 1) / 2]).toBeCloseTo(5 / 12, 7);
  expect(values.at(-1)).toBeCloseTo(1 / 3, 7);
  expect(control.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 10.5);
});

it('keeps adjacent curve events disjoint when adding the duration rounds up by one ULP', () => {
  const {param, curves} = gain();
  // Real Chromium rejected the final curve at 1.873054550229186 s.
  scheduleEnvelope(param, .41362375081599184, .046601722548623783, 1.6537614930421114,
    1.506032521961818, 1.2749746223297704, 'linear', 'exponential');
  expect(curves).toHaveLength(2);
  expect(curves[0].end).toBeCloseTo(curves[1].from, 14);
  expect(curves[0].values.at(-1)).toBe(curves[1].values[0]);
});

it('uses simple linear events for long straight ramps and skips elapsed edges', () => {
  const {param, control, curves} = gain();
  scheduleEnvelope(param, 0, 120, 3600, 119, 300, 'scurve', 'linear');
  expect(control.value).toBe(1);
  expect(curves).toHaveLength(0);
  expect(control.linearRampToValueAtTime.mock.calls).toEqual([[1, 3180], [0, 3480]]);
});
