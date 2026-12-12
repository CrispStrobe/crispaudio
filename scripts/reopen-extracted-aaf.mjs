// Run against the exact WAVs published by the native extractor. The browser
// receives only explicitly selected File objects, in reverse source order.
export async function reopenExtractedAaf({edit, edges, ranges}) {
  const {fromAaf} = await import('../src/lib/interchange/aaf.ts');
  const {linkExtractedAaf} = await import('../src/lib/interchange/linkExtractedAaf.ts');
  const {assembleCutImport} = await import('../src/lib/interchange/stageMedia.ts');
  const {pcmLink} = await import('../src/lib/pcmLinks.ts');
  const {serializeProject, deserializeProject} = await import('../src/lib/projectFile.ts');
  const signal = new AbortController().signal;
  let maxSlice = 0, bytes = 0, progress = 0;
  const files = Array.from(document.querySelector('input').files, file => ({
    name: file.name, size: file.size,
    slice(a, b) {
      if (a < 0 || b <= a || b > file.size || b - a > 1048576) throw Error('Unbounded WAV read');
      maxSlice = Math.max(maxSlice, b - a);
      // Count only PCM, independent of RIFF/RF64 header and final padding.
      const [start, end] = ranges[file.name];
      bytes += Math.max(0, Math.min(b, end) - Math.max(a, start));
      return file.slice(a, b);
    },
  }));
  const staged = await linkExtractedAaf(edit, files, signal, n => {
    if (!(n >= progress && n <= 1)) throw Error('Invalid progress');
    progress = n;
  });
  const scanned = bytes;
  if (progress !== 1 || scanned !== edit.sources.reduce((sum, s, i) =>
    sum + s.frames * s.channels * edit.pcmLinks[i].bits / 8, 0)) throw Error('Expected a single PCM scan');
  const project = {id: 'new', name: 'Return', sampleRate: 48000, masterEffects: [], tracks: [], duration: 0};
  const applied = assembleCutImport({project, sources: new Map(), cuts: fromAaf(edit, ''), staged,
    bindings: new Map()}, false);
  async function check({project, sources}) {
    if (sources.size !== edit.sources.length || project.tracks.length !== edit.tracks.length) throw Error('Missing recordings');
    for (const [i, track] of project.tracks.entries()) {
      const [cut] = track.segments, original = edit.tracks[i].clips[0], desc = edit.sources[i];
      const source = sources.get(cut.sourceId);
      if (!source?.regions || source.buffer || pcmLink(source).sha256 !== edit.pcmLinks[i].sha256 ||
          track.segments.length !== 1 || Math.round(cut.startTime * desc.rate) !== original.start ||
          Math.round(cut.duration * desc.rate) !== original.length ||
          Math.round(cut.sourceOffset * desc.rate) !== original.offset) throw Error('Incorrect AAF edit');
      for (const [edge, frame] of [0, desc.frames - 1].entries()) {
        const part = await source.regions.buffer(frame, 1, signal);
        for (let ch = 0; ch < desc.channels; ++ch) {
          if (part.getChannelData(ch)[0] !== Math.fround(edges[i][edge][ch])) throw Error('Incorrect PCM edge');
        }
      }
    }
  }
  await check(applied);
  const saved = serializeProject(applied.project, applied.sources, 'linked');
  if (JSON.parse(saved).version !== 6 || saved.length >= 16384 || saved.includes('file:')) {
    throw Error('Unexpected project payload');
  }
  const context = new OfflineAudioContext(2, 1, 48000);
  await check(await deserializeProject(saved, context, undefined, async name => files.find(f => f.name === name), signal));
  return {scanned, maxSlice, projectCharacters: saved.length};
}
