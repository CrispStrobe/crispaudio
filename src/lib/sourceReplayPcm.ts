import type {SampleRange} from './sourceEditing';

export const SOURCE_REPLAY_CHUNK_FRAMES=65536;

/** Bound work between opportunities to handle close, cancellation and edits.
 * This is a cooperative work interval, not a wall-clock latency guarantee. */
export function sourceReplayCheckpoint(signal:AbortSignal){
 let deadline=performance.now()+8;
 return async()=>{
  signal.throwIfAborted();
  if(performance.now()>=deadline){await new Promise<void>(resolve=>setTimeout(resolve,0));deadline=performance.now()+8;}
  signal.throwIfAborted();
 };
}

export function sourceReplayPcmShape(pcm:Float32Array[],channels:number,frames:number){
 if(!Array.isArray(pcm)||pcm.length!==channels||pcm.some(c=>!(c instanceof Float32Array)||c.length!==frames))throw new Error('sourceRecall.format');
}

/** Check the entire saved window, including samples outside a later crop or
 * selected mask. A downstream operation must never hide invalid processor PCM. */
export async function validateSourceReplayPcm(pcm:Float32Array[],channels:number,frames:number,signal:AbortSignal){
 signal.throwIfAborted();sourceReplayPcmShape(pcm,channels,frames);
 const checkpoint=sourceReplayCheckpoint(signal);
 for(const channel of pcm)for(let from=0;from<frames;from+=SOURCE_REPLAY_CHUNK_FRAMES){
  const end=Math.min(frames,from+SOURCE_REPLAY_CHUNK_FRAMES);
  for(let i=from;i<end;i++)if(!Number.isFinite(channel[i]))throw new Error('sourceRecall.format');
  await checkpoint();
 }
 signal.throwIfAborted();
}

/** Copy into fresh owned planes, preserving dry gaps and unselected channels.
 * The caller validates the selection against the saved operation window. */
export async function maskSourceReplayPcm(dry:Float32Array[],wet:Float32Array[],selection:{channel:number;ranges:SampleRange[]},signal:AbortSignal){
 const frames=dry[0]?.length??0;
 sourceReplayPcmShape(dry,dry.length,frames);
 await validateSourceReplayPcm(wet,dry.length,frames,signal);
 const checkpoint=sourceReplayCheckpoint(signal),pcm=dry.map(c=>new Float32Array(c.length));
 for(let ch=0;ch<pcm.length;ch++){
  for(let from=0;from<frames;from+=SOURCE_REPLAY_CHUNK_FRAMES){
   pcm[ch].set(dry[ch].subarray(from,Math.min(frames,from+SOURCE_REPLAY_CHUNK_FRAMES)),from);await checkpoint();
  }
  if(selection.channel<0||selection.channel===ch)for(const range of selection.ranges)for(let from=range.start;from<range.end;from+=SOURCE_REPLAY_CHUNK_FRAMES){
   pcm[ch].set(wet[ch].subarray(from,Math.min(range.end,from+SOURCE_REPLAY_CHUNK_FRAMES)),from);await checkpoint();
  }
 }
 signal.throwIfAborted();return pcm;
}
