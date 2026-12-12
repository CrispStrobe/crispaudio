import {invoke} from '@tauri-apps/api/core';
import {readFile,remove,stat} from '@tauri-apps/plugin-fs';
import {mediaJob} from '../../lib/mediaJob';
import {encodeSourceChannelsWav} from '../../lib/wavExport';
import {inspectPcmWav} from '../../lib/pcmWav';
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
  const wav=await encodeSourceChannelsWav(input.channels,input.sampleRate,signal);signal.throwIfAborted();
  if(wav.size<44||wav.size>plan.maxFileBytes)throw new Error('Plug-in input file exceeds its budget');
  // Mark before await: a late successful begin still belongs to this finally.
  begun=true;await invoke('recording_conversion_begin',{token});signal.throwIfAborted();
  const bytes=new Uint8Array(await wav.arrayBuffer());signal.throwIfAborted();
  const path=await invoke<string>('recording_conversion_write',bytes,{headers:{'x-conversion-token':token}});signal.throwIfAborted();
  if(typeof path!=='string'||!path)throw new Error('Invalid plug-in input file');
  const result=await mediaJob<Result>('audio_unit_plugin',{operation:'plugin-render',request:{id:effect.pluginId,path,offset:0,duration:plan.frames/input.sampleRate,parameters:effect.parameters,state:effect.state,bypass:false}},signal,discard);
  output=result.path;signal.throwIfAborted();
  if(!output||result.sampleRate!==input.sampleRate||result.frames!==plan.frames||!Number.isFinite(result.latency)||result.latency<0||result.latency>10)throw new Error('Invalid plug-in render format');
  const file=await stat(output);signal.throwIfAborted();
  if(!file.isFile||file.size<44||file.size>plan.maxFileBytes)throw new Error('Plug-in output file exceeds its budget');
  const encoded=await readFile(output);signal.throwIfAborted();
  if(encoded.byteLength>plan.maxFileBytes)throw new Error('Plug-in output file exceeds its budget');
  // Validate the actual WAV clock before decodeAudioData, whose implicit rate
  // conversion would otherwise hide a mismatched file behind valid metadata.
  const wavInfo=await inspectPcmWav({size:encoded.byteLength,slice:(start,end)=>new Blob([encoded.subarray(start,end)])},signal,false);
  if(wavInfo.sampleRate!==input.sampleRate||wavInfo.frames!==plan.frames||wavInfo.channels!==input.channels.length)throw new Error('Invalid plug-in render WAV format');
  const decoder=new OfflineAudioContext(input.channels.length,1,input.sampleRate),decoded=await decoder.decodeAudioData(encoded.buffer.slice(encoded.byteOffset,encoded.byteOffset+encoded.byteLength) as ArrayBuffer);signal.throwIfAborted();
  if(decoded.sampleRate!==input.sampleRate||decoded.length!==plan.frames||decoded.numberOfChannels!==input.channels.length)throw new Error('Invalid plug-in render PCM');
  const pcm:Float32Array[]=[];
  for(let ch=0;ch<input.channels.length;ch++){
   const processed=decoded.getChannelData(ch),next=new Float32Array(input.channels[ch]);
   for(let start=0;start<processed.length;start+=65536){
    signal.throwIfAborted();const end=Math.min(start+65536,processed.length);
    for(let i=start;i<end;i++)if(!Number.isFinite(processed[i]))throw new Error('Invalid plug-in render PCM');
    if(end<processed.length)await new Promise(resolve=>setTimeout(resolve,0));
   }
   next.set(processed.subarray(plan.range.start,plan.range.end),plan.range.start);pcm.push(next);
  }
  signal.throwIfAborted();return {pcm,latency:result.latency};
 }finally{
  // Only the helper's output and this transaction's staging are owned here.
  // Never publish preview input into the source map or retain it for Undo.
  try{if(output)await remove(output);}finally{if(begun)await invoke('recording_conversion_finish',{token,keep:false});}
 }
}
