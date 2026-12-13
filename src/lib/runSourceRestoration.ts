import {validateRestoration,type RestorationSettings,type RestorationResult} from './sourceRestoration';
import type {SampleRange} from './sourceEditing';
import {SOURCE_REPLAY_CHUNK_FRAMES,sourceReplayCheckpoint} from './sourceReplayPcm';

/** Preserve synchronous admission checks, then copy retained inputs before
 * creating the disposable worker. Only independent buffers may be transferred. */
export function runSourceRestoration(channels:Float32Array[],ranges:SampleRange[],rate:number,channel:number,settings:RestorationSettings,signal:AbortSignal):Promise<RestorationResult>{
 signal.throwIfAborted();validateRestoration(channels,ranges,rate,channel,settings);
 // Capture views, lengths and request values before yielding. Source samples
 // remain immutable during the request; shared memory is not an atomic snapshot.
 const inputs=Array.from(channels,plane=>({plane,frames:plane.length})),savedRanges=ranges.map(range=>({...range})),savedSettings={...settings};
 return copyAndRun(inputs,savedRanges,rate,channel,savedSettings,signal);
}

async function copyAndRun(inputs:{plane:Float32Array;frames:number}[],ranges:SampleRange[],rate:number,channel:number,settings:RestorationSettings,signal:AbortSignal):Promise<RestorationResult>{
 const checkpoint=sourceReplayCheckpoint(signal),copies:Float32Array<ArrayBuffer>[]=[];
 for(const {plane,frames} of inputs){
  signal.throwIfAborted();
  const copy=new Float32Array(frames);
  for(let first=0;first<frames;first+=SOURCE_REPLAY_CHUNK_FRAMES){
   signal.throwIfAborted();
   if(plane.length!==frames)throw new Error('restoration.invalid');
   copy.set(plane.subarray(first,Math.min(frames,first+SOURCE_REPLAY_CHUNK_FRAMES)),first);await checkpoint();
  }
  if(plane.length!==frames)throw new Error('restoration.invalid');
  copies.push(copy);
 }
 signal.throwIfAborted();
 const frames=inputs[0].frames,dryBackings=new Set(inputs.map(input=>input.plane.buffer));
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL('./sourceRestoration.worker.ts',import.meta.url),{type:'module'});let settled=false;
  const finish=(complete:()=>void)=>{
   if(settled)return;settled=true;signal.removeEventListener('abort',abort);
   worker.onmessage=null;worker.onerror=null;worker.onmessageerror=null;worker.terminate();complete();
  };
  const abort=()=>finish(()=>reject(signal.reason??new DOMException('Cancelled','AbortError')));
  const failed=()=>finish(()=>reject(new Error('restoration.failed')));
  signal.addEventListener('abort',abort,{once:true});
  worker.onmessage=event=>{
   if(settled)return;if(signal.aborted){abort();return;}
   const data:unknown=event.data;
   if(!data||typeof data!=='object'||Array.isArray(data)){failed();return;}
   if('error' in data){
    const error=data.error;
    if(typeof error==='string'&&error)finish(()=>reject(new Error(error)));else failed();
    return;
   }
   const result='channels' in data?data.channels:undefined;
   if(!Array.isArray(result)||result.length!==inputs.length||
      !('repaired' in data)||!Number.isSafeInteger(data.repaired)||(data.repaired as number)<0||
      !('skipped' in data)||!Number.isSafeInteger(data.skipped)||(data.skipped as number)<0||
      !('peak' in data)||typeof data.peak!=='number'||!Number.isFinite(data.peak)||data.peak<0){failed();return;}
   // restoreSource returns complete independent planes, transferred back from
   // its worker. No retained backing, shared plane or partial view is owned here.
   const backings=new Set(dryBackings);
   for(const plane of result){
    if(!(plane instanceof Float32Array)||plane.length!==frames||!(plane.buffer instanceof ArrayBuffer)||plane.byteOffset!==0||plane.byteLength!==plane.buffer.byteLength||backings.has(plane.buffer)){failed();return;}
    backings.add(plane.buffer);
   }
   finish(()=>resolve(data as RestorationResult));
  };
  worker.onerror=event=>{event.preventDefault?.();if(signal.aborted)abort();else failed();};
  worker.onmessageerror=()=>{if(signal.aborted)abort();else failed();};
  // Construction can fail or trigger cancellation before the listener exists.
  if(signal.aborted){abort();return;}
  try{worker.postMessage({channels:copies,ranges,rate,channel,settings},copies.map(plane=>plane.buffer));}catch(error){finish(()=>reject(error));}
 });
}
