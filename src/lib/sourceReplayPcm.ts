import {sampleRanges,type SampleRange} from './sourceEditing';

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

/** Consume a fresh owned helper result, restoring dry gaps and unselected
 * channels in place. Never pass retained previews or source planes as wet PCM.
 * The caller validates the selection against the saved operation window. */
export async function maskOwnedSourceReplayPcm(dry:Float32Array[],wet:Float32Array[],selection:{channel:number;ranges:SampleRange[]},signal:AbortSignal){
 signal.throwIfAborted();
 const frames=dry[0]?.length??0;
 sourceReplayPcmShape(dry,dry.length,frames);
 sourceReplayPcmShape(wet,dry.length,frames);
 const buffers=new Set(dry.map(channel=>channel.buffer));
 for(const channel of wet){
  if(!(channel.buffer instanceof ArrayBuffer)||channel.byteOffset!==0||channel.byteLength!==channel.buffer.byteLength||buffers.has(channel.buffer))throw new Error('sourceRecall.format');
  buffers.add(channel.buffer);
 }
 // Validate all wet samples before masking can hide an invalid dry gap or
 // unselected channel. Cancellation may discard only these consumed planes.
 await validateSourceReplayPcm(wet,dry.length,frames,signal);
 const checkpoint=sourceReplayCheckpoint(signal),selected=sampleRanges(selection.ranges,frames);
 for(let ch=0;ch<wet.length;ch++){
  const ranges=selection.channel<0||selection.channel===ch?selected:[];
  let from=0;
  for(let index=0;index<=ranges.length;index++){
   const end=ranges[index]?.start??frames;
   for(;from<end;from+=SOURCE_REPLAY_CHUNK_FRAMES){
    wet[ch].set(dry[ch].subarray(from,Math.min(end,from+SOURCE_REPLAY_CHUNK_FRAMES)),from);await checkpoint();
   }
   from=ranges[index]?.end??frames;
  }
 }
 signal.throwIfAborted();return wet;
}
