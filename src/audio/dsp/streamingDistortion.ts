/*
 * Copyright (C) 2013 Google Inc. All rights reserved.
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
// As in media/src/distortion.rs, use the WebKit half-band kernels
// (UpSampler and DownSampler ae88abe108bcccf28bd309adeed1d0522595e901).
// The down kernel is exactly half the up kernel and both are symmetric.
const kernel = Float32Array.from({length: 64}, (_, i) => {
  const phase = Math.PI * (i + .5 - 64);
  const w = 2 * Math.PI * (i + .5) / 128;
  return Math.sin(phase) / phase * (.42 - .5 * Math.cos(w) + .08 * Math.cos(2 * w));
});

function filter(history: Float32Array, cursor: number) {
  let sum = 0;
  for (let i = 0; i < 64; i++) {
    sum += (history[(cursor - i) & 127] + history[(cursor + 1 + i) & 127]) * kernel[i];
  }
  return Math.fround(sum);
}

// Insert the processor between a 2x interpolator and its decimator. The
// down filter uses the odd sample preceding the current even phase.
function twice(process: (sample: number) => number) {
  const input = new Float32Array(128), even = new Float32Array(128), odd = new Float32Array(128);
  let cursor = 0, last = 0;
  return (x: number) => {
    input[cursor] = x;
    const center = (cursor + 64) & 127;
    even[cursor] = process(input[center]);
    odd[cursor] = last;
    last = process(filter(input, cursor));
    const out = Math.fround(.5 * (even[center] + filter(odd, cursor)));
    cursor = (cursor + 1) & 127;
    return out;
  };
}

export function oversampledDistortion(curve: Float32Array) {
  return twice(twice(sample => {
    const index = (Math.min(1, Math.max(-1, sample)) + 1) * 127.5;
    const i = Math.floor(index);
    return Math.fround(curve[i] + (curve[Math.min(i + 1, 255)] - curve[i]) * (index - i));
  }));
}
