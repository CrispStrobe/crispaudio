/*
 * Copyright (C) 2011 Google Inc. All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 *
 * 1.  Redistributions of source code must retain the above copyright
 *     notice, this list of conditions and the following disclaimer.
 * 2.  Redistributions in binary form must reproduce the above copyright
 *     notice, this list of conditions and the following disclaimer in the
 *     documentation and/or other materials provided with the distribution.
 * 3.  Neither the name of Apple Inc. ("Apple") nor the names of
 *     its contributors may be used to endorse or promote products derived
 *     from this software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY APPLE AND ITS CONTRIBUTORS "AS IS" AND ANY
 * EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL APPLE OR ITS CONTRIBUTORS BE LIABLE FOR ANY
 * DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
 * LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
 * ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
 * (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
 * THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
// Port of media/src/compressor.rs (WebKit DynamicsCompressorKernel,
// ae88abe108bcccf28bd309adeed1d0522595e901), scaled to the project rate.
const db = (x: number) => 20 * Math.log10(x);
const linear = (x: number) => 10 ** (x / 20);
const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));

export function stereoCompressor(p: Record<string, number>, sampleRate: number, lookahead: number, mono: boolean) {
  const thresholdDb = clamp(p.threshold ?? -24, -100, 0);
  const threshold = linear(thresholdDb);
  const kneeDb = thresholdDb + clamp(p.knee ?? 5, 0, 40);
  const knee = linear(kneeDb);
  const slope = 1 / clamp(p.ratio ?? 4, 1, 20);
  const attack = clamp(p.attack ?? .003, .001, 1) * sampleRate;
  const release = clamp(p.release ?? .25, 0, 1) * sampleRate;
  const historyL = new Float32Array(lookahead), historyR = new Float32Array(lookahead);
  let low = .1, high = 1e4, k = 5;
  const curve = (x: number) => x < threshold ? x : threshold - Math.expm1(-k * (x - threshold)) / k;
  // Solve for an exponential knee tangent to the chosen slope in dB.
  for (let i = 0; i < 15; i++) {
    if (db(curve(knee * 1.001) / curve(knee)) / db(1.001) < slope) high = k;
    else low = k;
    k = Math.sqrt(low * high);
  }
  const kneeY = db(curve(knee));
  const compress = (x: number) => x < knee ? curve(x) : linear(kneeY + slope * (db(x) - kneeDb));
  const makeup = compress(1) ** -.6;
  let cursor = 0, detector = 0, gain = 1, maxAttack = -1, desired = 0, coefficient = 0;

  function update() {
    desired = Math.asin(detector) * 2 / Math.PI;
    const delta = db(gain / desired);
    if (desired > gain) {
      maxAttack = -1;
      const x = .25 * (clamp(Number.isFinite(delta) ? delta : -1, -12, 0) + 12);
      // WebKit's adaptive release polynomial for zones .09, .16, .42, .98.
      const frames = release * (.09 + x * (.005988750244256685 + x * (.050409513441085324 +
        x * (.012655416910923124 + x * .00094631940373504))));
      coefficient = frames > 0 ? linear(5 / frames) : Infinity;
    } else {
      maxAttack = Math.max(maxAttack, Number.isFinite(delta) ? delta : 1);
      coefficient = 1 - (.25 / Math.max(.5, maxAttack)) ** (1 / attack);
    }
  }

  function step(frame: number, level: number) {
    if (frame % 32 === 0) update();
    const attenuation = level <= .0001 ? 1 : compress(level) / level;
    const speed = attenuation > detector ? linear(Math.max(2, -db(attenuation)) / (.0025 * sampleRate)) - 1 : 1;
    detector = Math.min(1, detector + (attenuation - detector) * speed);
    if (coefficient < 1) gain += (desired - gain) * coefficient;
    else gain = Number.isFinite(coefficient) ? Math.min(1, gain * coefficient) : 1;
  }

  let started = false;
  return (left: Float32Array, right: Float32Array, start: number, end: number, first: number) => {
    if (!started) {
      // A late clip's detector has been seeing silence. Skip the hours after
      // it settles, keeping the 32-frame control clock aligned to the project.
      const warm = Math.min(first, Math.ceil(sampleRate * 2 / 32) * 32 + first % 32);
      for (let f = 0; f < warm; f++) step(f, 0);
      started = true;
    }
    for (let i = start; i < end; i++) {
      const l = left[i], r = mono ? l : right[i];
      step(first + (i - start), Math.max(Math.abs(l), Math.abs(r)));
      const scale = makeup * Math.sin(Math.PI / 2 * gain);
      left[i] = historyL[cursor] * scale;
      right[i] = historyR[cursor] * scale;
      historyL[cursor] = l;
      historyR[cursor] = r;
      if (++cursor === lookahead) cursor = 0;
    }
  };
}
