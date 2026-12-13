import {validateSourceReplayUtility,type SourceReplayUtilityOperation,type SourceReplayUtilityRequest} from './sourceReplayUtility';
import type {SampleRange} from './sourceEditing';

/** Transfer fresh copies to a disposable worker. Cancelling a large synchronous
 * utility terminates its worker; retained source/preview PCM is never detached. */
export async function runSourceReplayUtility(channels:Float32Array[],ranges:SampleRange[],operation:SourceReplayUtilityOperation,channel:number,targetDb:number,rate:number,signal:AbortSignal):Promise<Float32Array[]>{
 signal.throwIfAborted();
 const input:SourceReplayUtilityRequest={channels,ranges,operation,channel,targetDb,rate},frames=validateSourceReplayUtility(input),savedRanges=ranges.map(range=>({...range}));
 const copies=channels.map(()=>new Float32Array(frames));let deadline=performance.now()+8;
 for(let ch=0;ch<channels.length;ch++)for(let start=0;start<frames;start+=65536){
  signal.throwIfAborted();copies[ch].set(channels[ch].subarray(start,Math.min(frames,start+65536)),start);
  if(performance.now()>=deadline){await new Promise<void>(resolve=>setTimeout(resolve,0));deadline=performance.now()+8;signal.throwIfAborted();}
 }
 signal.throwIfAborted();
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL('./sourceReplayUtility.worker.ts',import.meta.url),{type:'module'});let settled=false;
  const finish=(complete:()=>void)=>{
   if(settled)return;settled=true;signal.removeEventListener('abort',abort);
   worker.onmessage=null;worker.onerror=null;worker.onmessageerror=null;worker.terminate();complete();
  };
  const abort=()=>finish(()=>reject(signal.reason??new DOMException('Cancelled','AbortError')));
  signal.addEventListener('abort',abort,{once:true});
  worker.onmessage=event=>{
   if(settled)return;if(signal.aborted){abort();return;}
   const data:unknown=event.data;
   if(data&&typeof data==='object'&&'error' in data&&typeof data.error==='string'){const error=data.error;finish(()=>reject(new Error(error)));return;}
   const result=data&&typeof data==='object'&&'channels' in data?data.channels:undefined;
   if(!Array.isArray(result)||result.length!==channels.length){finish(()=>reject(new Error('sourceRecall.format')));return;}
   const buffers=new Set<ArrayBuffer>();
   for(const plane of result){
    if(!(plane instanceof Float32Array)||plane.length!==frames||!(plane.buffer instanceof ArrayBuffer)||plane.byteOffset!==0||plane.byteLength!==plane.buffer.byteLength||buffers.has(plane.buffer)){finish(()=>reject(new Error('sourceRecall.format')));return;}
    buffers.add(plane.buffer);
   }
   finish(()=>resolve(result));
  };
  worker.onerror=event=>{event.preventDefault?.();finish(()=>reject(new Error('sourceRecall.format')));};
  worker.onmessageerror=()=>finish(()=>reject(new Error('sourceRecall.format')));
  if(signal.aborted){abort();return;}
  try{worker.postMessage({...input,channels:copies,ranges:savedRanges},copies.map(plane=>plane.buffer));}catch(error){finish(()=>reject(error));}
 });
}
