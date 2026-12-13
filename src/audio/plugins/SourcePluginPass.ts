import {invoke} from '@tauri-apps/api/core';
import {readFile,remove,stat} from '@tauri-apps/plugin-fs';
import {mediaJob} from '../../lib/mediaJob';
import {encodeSourceChannelsWavBytes} from '../../lib/wavExport';
import {inspectPcmWav} from '../../lib/pcmWav';
import {SOURCE_REPLAY_CHUNK_FRAMES,sourceReplayCheckpoint} from '../../lib/sourceReplayPcm';
import type {NativeSourceInput} from '../engine/NativeSourceAudition';

export interface SourcePluginPassPlan {
 frames:number;
 range:{start:number;end:number};
 maxFileBytes:number;
}
interface Result {path?:string;sampleRate:number;frames:number;latency:number}
const discard=async(result:Result)=>{if(result.path)await remove(result.path);};
let settled=Promise.resolve();
export async function waitSourcePluginPasses(){await settled;}

/** Ordinary previews, recalled recipes and display snapshots share one owner.
 * Each caller supplies its own admission policy; waiting never allocates PCM.
 * Cancellation does not release ownership until the helper and files settle. */
export async function renderOwnedSourcePluginPass(input:NativeSourceInput,signal:AbortSignal,planFor:(input:NativeSourceInput)=>SourcePluginPassPlan){
 const previous=settled;let release!:()=>void;settled=new Promise<void>(done=>{release=done;});
 try{await previous;signal.throwIfAborted();return await render(input,signal,planFor(input));}finally{release();}
}

async function render(input:NativeSourceInput,signal:AbortSignal,plan:SourcePluginPassPlan){
 signal.throwIfAborted();
 const effect=structuredClone(input.effect),token=crypto.randomUUID();
 let begun=false,output:string|undefined;
 try{
  const wav=await encodeSourceChannelsWavBytes(input.channels,input.sampleRate,signal);signal.throwIfAborted();
  if(wav.byteLength<44||wav.byteLength>plan.maxFileBytes)throw new Error('Plug-in input file exceeds its budget');
  // Mark before await: a late successful begin still belongs to this finally.
  begun=true;await invoke('recording_conversion_begin',{token});signal.throwIfAborted();
  // The codec returned private WAV bytes; staging needs only a view, without
  // a Blob snapshot and complete readback. Retained PCM was copied before transfer.
  const bytes=new Uint8Array(wav);
  const path=await invoke<string>('recording_conversion_write',bytes,{headers:{'x-conversion-token':token}});signal.throwIfAborted();
  if(typeof path!=='string'||!path)throw new Error('Invalid plug-in input file');
  const result=await mediaJob<Result>('audio_unit_plugin',{operation:'plugin-render',request:{id:effect.pluginId,path,offset:0,duration:plan.frames/input.sampleRate,parameters:effect.parameters,state:effect.state,bypass:false}},signal,discard);
  output=result.path;signal.throwIfAborted();
  if(!output||result.sampleRate!==input.sampleRate||result.frames!==plan.frames||!Number.isFinite(result.latency)||result.latency<0||result.latency>10)throw new Error('Invalid plug-in render format');
  const file=await stat(output);signal.throwIfAborted();
  if(!file.isFile||file.size<44||file.size>plan.maxFileBytes)throw new Error('Plug-in output file exceeds its budget');
  const encoded=await readFile(output);signal.throwIfAborted();
  if(encoded.byteLength>plan.maxFileBytes)throw new Error('Plug-in output file exceeds its budget');
  // readFile owns this response. Isolate views/shared backing once so header
  // inspection and decoding see the same snapshot. The complete ordinary
  // backing can be detached by decoding after inspection has succeeded.
  const decodeBytes=encoded.buffer instanceof ArrayBuffer&&encoded.byteOffset===0&&encoded.byteLength===encoded.buffer.byteLength?encoded.buffer:new Uint8Array(encoded).buffer;
  const wavBytes=new Uint8Array(decodeBytes);
  // Validate the actual WAV clock before decodeAudioData, whose implicit rate
  // conversion would otherwise hide a mismatched file behind valid metadata.
  const wavInfo=await inspectPcmWav({size:wavBytes.byteLength,slice:(start,end)=>new Blob([wavBytes.subarray(start,end)])},signal,false);
  if(wavInfo.sampleRate!==input.sampleRate||wavInfo.frames!==plan.frames||wavInfo.channels!==input.channels.length)throw new Error('Invalid plug-in render WAV format');
  const decoder=new OfflineAudioContext(input.channels.length,1,input.sampleRate),decoded=await decoder.decodeAudioData(decodeBytes);signal.throwIfAborted();
  if(decoded.sampleRate!==input.sampleRate||decoded.length!==plan.frames||decoded.numberOfChannels!==input.channels.length)throw new Error('Invalid plug-in render PCM');
  const pcm=await ownDecodedPcm(decoded,input.channels,plan,signal);
  signal.throwIfAborted();return {pcm,latency:result.latency};
 }finally{
  // Only the helper's output and this transaction's staging are owned here.
  // Never publish preview input into the source map or retain it for Undo.
  try{if(output)await remove(output);}finally{if(begun)await invoke('recording_conversion_finish',{token,keep:false});}
 }
}

/** The decoded AudioBuffer is private to this pass and never played or shared.
 * Reuse its complete, distinct planes when possible; other browser layouts
 * receive owned copies. Validate every wet sample before restoring dry gaps. */
async function ownDecodedPcm(decoded:AudioBuffer,dry:Float32Array[],plan:SourcePluginPassPlan,signal:AbortSignal){
 signal.throwIfAborted();
 const decodedPlanes=Array.from({length:dry.length},(_,ch)=>decoded.getChannelData(ch));
 if(decodedPlanes.some(plane=>!(plane instanceof Float32Array)||plane.length!==plan.frames))throw new Error('Invalid plug-in render PCM');
 const backings=new Set(dry.map(plane=>plane.buffer));
 const reusable=decodedPlanes.every(plane=>{
  if(!(plane.buffer instanceof ArrayBuffer)||plane.byteOffset!==0||plane.byteLength!==plane.buffer.byteLength||backings.has(plane.buffer))return false;
  backings.add(plane.buffer);return true;
 });
 const checkpoint=sourceReplayCheckpoint(signal);
 const copy=async(from:Float32Array,to:Float32Array,start:number,end:number)=>{
  for(let first=start;first<end;first+=SOURCE_REPLAY_CHUNK_FRAMES){
   signal.throwIfAborted();to.set(from.subarray(first,Math.min(end,first+SOURCE_REPLAY_CHUNK_FRAMES)),first);await checkpoint();
  }
 };
 const pcm=reusable?decodedPlanes:decodedPlanes.map(plane=>new Float32Array(plane.length));
 // Copy all fallback planes before validation: shared input can change, while
 // the finite scan and subsequent masks must operate on one owned snapshot.
 if(!reusable)for(let ch=0;ch<pcm.length;ch++)await copy(decodedPlanes[ch],pcm[ch],0,plan.frames);
 for(const plane of pcm)for(let start=0;start<plan.frames;start+=SOURCE_REPLAY_CHUNK_FRAMES){
  signal.throwIfAborted();const end=Math.min(start+SOURCE_REPLAY_CHUNK_FRAMES,plan.frames);
  for(let i=start;i<end;i++)if(!Number.isFinite(plane[i]))throw new Error('Invalid plug-in render PCM');
  await checkpoint();
 }
 for(let ch=0;ch<pcm.length;ch++){
  await copy(dry[ch],pcm[ch],0,plan.range.start);
  await copy(dry[ch],pcm[ch],plan.range.end,plan.frames);
 }
 signal.throwIfAborted();return pcm;
}
