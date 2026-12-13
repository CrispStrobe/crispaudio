import {afterEach,expect,it,vi} from 'vitest';
import {runSourceReplayUtility} from '../../../src/lib/runSourceReplayUtility';
import {processSourceReplayUtility,processOwnedSourceReplayUtility,type SourceReplayUtilityOperation,type SourceReplayUtilityRequest} from '../../../src/lib/sourceReplayUtility';

class FakeWorker {
 static all:FakeWorker[]=[];
 static postingError:Error|undefined;
 onmessage:((event:{data:unknown})=>void)|null=null;
 onerror:((event:{preventDefault?:()=>void})=>void)|null=null;
 onmessageerror:(()=>void)|null=null;
 terminate=vi.fn();
 postMessage=vi.fn<(request:SourceReplayUtilityRequest,transfer:ArrayBuffer[])=>void>(()=>{if(FakeWorker.postingError)throw FakeWorker.postingError;});
 constructor(){FakeWorker.all.push(this);}
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();FakeWorker.all=[];FakeWorker.postingError=undefined;});
function fixture(operation:SourceReplayUtilityOperation='invert'):SourceReplayUtilityRequest{
 return {channels:[new Float32Array([1,2,3,4]),new Float32Array([4,3,2,1])],ranges:[{start:1,end:3}],operation,channel:-1,targetDb:-6,rate:48000};
}
function run(request=fixture(),signal=new AbortController().signal){return runSourceReplayUtility(request.channels,request.ranges,request.operation,request.channel,request.targetDb,request.rate,signal);}

it('transfers owned inputs and runs real utility math without detaching originals or changing dry samples',async()=>{
 vi.stubGlobal('Worker',FakeWorker);const request=fixture(),controller=new AbortController(),pending=run(request,controller.signal),worker=FakeWorker.all[0],late=worker.onmessage!;
 const [posted,transfer]=worker.postMessage.mock.calls[0];
 expect(transfer).toEqual(posted.channels.map(plane=>plane.buffer));
 for(let ch=0;ch<request.channels.length;ch++){expect(posted.channels[ch]).not.toBe(request.channels[ch]);expect(posted.channels[ch]).toEqual(request.channels[ch]);expect(transfer).not.toContain(request.channels[ch].buffer);}
 expect(posted.ranges).not.toBe(request.ranges);expect(posted.ranges[0]).not.toBe(request.ranges[0]);
 const transferred=structuredClone(posted,{transfer});
 // Node's structuredClone returns its own realm's typed arrays; a real browser
 // worker receives arrays in the worker's realm. Rebind the test-only delivery.
 transferred.channels=transferred.channels.map(plane=>new Float32Array(plane));
 const owned=transferred.channels.map(plane=>plane.buffer),processed=processOwnedSourceReplayUtility(transferred);
 expect(processed.map(plane=>plane.buffer)).toEqual(owned);
 processed.forEach((plane,ch)=>expect(plane).toBe(transferred.channels[ch]));
 expect(posted.channels.every(plane=>plane.byteLength===0)).toBe(true);
 expect(request.channels.map(plane=>[...plane])).toEqual([[1,2,3,4],[4,3,2,1]]);
 worker.onmessage!({data:{channels:processed}});
 const output=await pending;expect(output.map(plane=>[...plane])).toEqual([[1,-2,-3,4],[4,-3,-2,1]]);
 expect(worker.terminate).toHaveBeenCalledOnce();expect(worker.onmessage).toBeNull();expect(worker.onerror).toBeNull();expect(worker.onmessageerror).toBeNull();
 controller.abort();late({data:{channels:[new Float32Array(4),new Float32Array(4)]}});expect(worker.terminate).toHaveBeenCalledOnce();
});

it('normalizes disjoint ranges using the selected channel and one shared gain',()=>{
 const request:SourceReplayUtilityRequest={...fixture('normalize'),channels:[new Float32Array([.1,.25,-.5,.9,.4,.75,-1,.3]),new Float32Array(8).fill(-.2)],ranges:[{start:1,end:3},{start:5,end:7}],channel:0,targetDb:20*Math.log10(.5)};
 const output=processSourceReplayUtility(request);expect([...output[0]]).toEqual([...new Float32Array([.1,.125,-.25,.9,.4,.375,-.5,.3])]);expect(output[1]).toEqual(request.channels[1]);expect([...request.channels[0]]).toEqual([...new Float32Array([.1,.25,-.5,.9,.4,.75,-1,.3])]);
});

it('preserves independent DC means, saved fade length and silence masks',()=>{
 const request:SourceReplayUtilityRequest={...fixture('dc'),channels:[new Float32Array([1,2,3,4,8,6,8,10])],ranges:[{start:0,end:4},{start:5,end:8}]};
 expect([...processSourceReplayUtility(request)[0]]).toEqual([-1.5,-.5,.5,1.5,8,-2,0,2]);
 expect([...processSourceReplayUtility({...request,operation:'fade',channels:[new Float32Array(8).fill(1)],ranges:[{start:0,end:8}]})[0]]).toEqual([0,.25,.5,.75,.75,.5,.25,0]);
 expect([...processSourceReplayUtility({...request,operation:'silence'})[0]]).toEqual([0,0,0,0,8,0,0,0]);
});

it.each([
 ['swap',[[1,3,2,4],[4,2,3,1]]],
 ['mono',[[1,2.5,2.5,4],[4,2.5,2.5,1]]],
 ['leftToRight',[[1,2,3,4],[4,2,3,1]]],
 ['rightToLeft',[[1,3,2,4],[4,3,2,1]]],
] as const)('keeps stereo boundaries while replaying %s',(operation,expected)=>{
 expect(processSourceReplayUtility(fixture(operation)).map(plane=>[...plane])).toEqual(expected);
});

it('rejects pre-aborted input before allocating a worker',async()=>{
 vi.stubGlobal('Worker',FakeWorker);const controller=new AbortController();controller.abort();await expect(run(fixture(),controller.signal)).rejects.toMatchObject({name:'AbortError'});expect(FakeWorker.all).toHaveLength(0);
});

it('cancels while copying without detaching or posting any source buffers',async()=>{
 vi.stubGlobal('Worker',FakeWorker);let clock=0;vi.spyOn(performance,'now').mockImplementation(()=>clock+=10);
 const controller=new AbortController(),request={...fixture(),channels:[new Float32Array(200000).fill(.25)]},pending=run(request,controller.signal);controller.abort();
 await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(FakeWorker.all).toHaveLength(0);expect(request.channels[0].length).toBe(200000);expect(request.channels[0][199999]).toBe(.25);
});

it('terminates active processing, rejects promptly and ignores a late worker result',async()=>{
 vi.stubGlobal('Worker',FakeWorker);const controller=new AbortController(),pending=run(fixture(),controller.signal),worker=FakeWorker.all[0],late=worker.onmessage!;controller.abort();
 await expect(pending).rejects.toMatchObject({name:'AbortError'});late({data:{channels:processSourceReplayUtility(fixture())}});expect(worker.terminate).toHaveBeenCalledOnce();expect(worker.onmessage).toBeNull();
});

it('closes the abort race during worker creation without sending work',async()=>{
 const controller=new AbortController();class AbortingWorker extends FakeWorker{constructor(){super();controller.abort();}}
 vi.stubGlobal('Worker',AbortingWorker);await expect(run(fixture(),controller.signal)).rejects.toMatchObject({name:'AbortError'});expect(FakeWorker.all[0].postMessage).not.toHaveBeenCalled();expect(FakeWorker.all[0].terminate).toHaveBeenCalledOnce();
});

it.each(['onerror','onmessageerror'] as const)('settles %s, terminates once and ignores competing callbacks',async event=>{
 vi.stubGlobal('Worker',FakeWorker);const controller=new AbortController(),pending=run(fixture(),controller.signal),worker=FakeWorker.all[0],late=worker.onmessage!;
 if(event==='onerror')worker.onerror!({preventDefault:vi.fn()});else worker.onmessageerror!();
 await expect(pending).rejects.toThrow('sourceRecall.format');controller.abort();late({data:{channels:processSourceReplayUtility(fixture())}});expect(worker.terminate).toHaveBeenCalledOnce();
});

it('cleans up a transfer failure and propagates a reported processing error',async()=>{
 vi.stubGlobal('Worker',FakeWorker);FakeWorker.postingError=new Error('transfer failed');await expect(run()).rejects.toThrow('transfer failed');expect(FakeWorker.all[0].terminate).toHaveBeenCalledOnce();
 FakeWorker.postingError=undefined;const pending=run(),worker=FakeWorker.all[1];worker.onmessage!({data:{error:'sourceEditor.invalidPcm'}});await expect(pending).rejects.toThrow('sourceEditor.invalidPcm');expect(worker.terminate).toHaveBeenCalledOnce();
});

it('rejects worker construction failure',async()=>{
 vi.stubGlobal('Worker',class{constructor(){throw new Error('worker unavailable');}});await expect(run()).rejects.toThrow('worker unavailable');
});

it.each([
 ['null',()=>null],
 ['missing channels',()=>({})],
 ['wrong channel count',()=>({channels:[new Float32Array(4)]})],
 ['wrong frames',()=>({channels:[new Float32Array(3),new Float32Array(4)]})],
 ['wrong type',()=>({channels:[new Float64Array(4),new Float32Array(4)]})],
 ['sparse channels',()=>({channels:new Array(2)})],
 ['retained oversized buffer',()=>({channels:[new Float32Array(8).subarray(0,4),new Float32Array(4)]})],
 ['aliased channels',()=>{const plane=new Float32Array(4);return {channels:[plane,plane]};}],
])('rejects a malformed %s reply and terminates the worker',async(_name,reply)=>{
 vi.stubGlobal('Worker',FakeWorker);const pending=run(),worker=FakeWorker.all[0];worker.onmessage!({data:reply()});await expect(pending).rejects.toThrow('sourceRecall.format');expect(worker.terminate).toHaveBeenCalledOnce();
});

it.each([
 ['unknown operation',{operation:'repair'}],
 ['unadmitted rate',{rate:96000}],
 ['oversized window',{channels:[new Float32Array(48000*30+1)]}],
 ['invalid channel',{channel:2}],
 ['stereo operation on one channel',{operation:'swap',channel:0}],
 ['invalid gain',{targetDb:1}],
 ['out-of-window range',{ranges:[{start:0,end:5}]}],
 ['fractional range',{ranges:[{start:.5,end:3}]}],
] as const)('refuses %s before starting a worker',async(_name,change)=>{
 vi.stubGlobal('Worker',FakeWorker);await expect(run({...fixture(),...change} as SourceReplayUtilityRequest)).rejects.toThrow();expect(FakeWorker.all).toHaveLength(0);
});

it('rejects nonfinite output inside the worker, including a dry channel',()=>{
 const request=fixture();request.channel=0;request.channels[1][0]=NaN;expect(()=>processSourceReplayUtility(request)).toThrow('sourceRecall.format');
});
