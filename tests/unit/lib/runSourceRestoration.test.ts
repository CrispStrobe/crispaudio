import {afterEach,expect,it,vi} from 'vitest';
import {runSourceRestoration} from '../../../src/lib/runSourceRestoration';
import {DEFAULT_RESTORATION,RESTORATION_BYTES,restoreSource,type RestorationSettings} from '../../../src/lib/sourceRestoration';
import type {SampleRange} from '../../../src/lib/sourceEditing';

interface Request {channels:Float32Array[];ranges:SampleRange[];rate:number;channel:number;settings:RestorationSettings}
class FakeWorker {
 static all:FakeWorker[]=[];
 static postingError:Error|undefined;
 static duringConstruction:(()=>void)|undefined;
 onmessage:((event:{data:unknown})=>void)|null=null;
 onerror:((event:{preventDefault?:()=>void})=>void)|null=null;
 onmessageerror:(()=>void)|null=null;
 terminate=vi.fn();
 postMessage=vi.fn<(request:Request,transfer:ArrayBuffer[])=>void>(()=>{if(FakeWorker.postingError)throw FakeWorker.postingError;});
 constructor(){FakeWorker.all.push(this);FakeWorker.duringConstruction?.();}
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();FakeWorker.all=[];FakeWorker.postingError=undefined;FakeWorker.duringConstruction=undefined;});
function fixture(frames=4800):Request{
 return {channels:[Float32Array.from({length:frames},(_,i)=>.3*Math.sin(i/17)),Float32Array.from({length:frames},(_,i)=>.2*Math.cos(i/11))],ranges:[{start:0,end:frames}],rate:48000,channel:0,settings:{...DEFAULT_RESTORATION}};
}
function run(request=fixture(),signal=new AbortController().signal){return runSourceRestoration(request.channels,request.ranges,request.rate,request.channel,request.settings,signal);}
function reply(frames=4800){return {channels:[new Float32Array(frames),new Float32Array(frames)],repaired:0,skipped:0,peak:0};}
async function worker(index=0){await vi.waitFor(()=>expect(FakeWorker.all.length).toBeGreaterThan(index),{interval:1});return FakeWorker.all[index];}

it('transfers independent PCM, preserves real restoration output and settles ownership once',async()=>{
 vi.stubGlobal('Worker',FakeWorker);const request=fixture(),before=request.channels.map(plane=>plane.slice()),expected=restoreSource(request.channels,request.ranges,request.rate,request.channel,request.settings),controller=new AbortController(),pending=run(request,controller.signal),active=await worker(),late=active.onmessage!;
 const [posted,transfer]=active.postMessage.mock.calls[0];
 expect(transfer).toEqual(posted.channels.map(plane=>plane.buffer));
 for(let ch=0;ch<request.channels.length;ch++){expect(posted.channels[ch]).not.toBe(request.channels[ch]);expect(posted.channels[ch]).toEqual(request.channels[ch]);expect(transfer).not.toContain(request.channels[ch].buffer);}
 expect(posted.ranges).not.toBe(request.ranges);expect(posted.ranges[0]).not.toBe(request.ranges[0]);expect(posted.settings).not.toBe(request.settings);
 const transferred=structuredClone(posted,{transfer});
 expect(posted.channels.every(plane=>plane.byteLength===0)).toBe(true);
 // Node's structuredClone delivers its own realm's arrays. Rebind this test-only
 // boundary to the receiving realm, as a real Worker delivery does naturally.
 transferred.channels=transferred.channels.map(plane=>new Float32Array(plane));
 const processed=restoreSource(transferred.channels,transferred.ranges,transferred.rate,transferred.channel,transferred.settings),delivered=structuredClone(processed,{transfer:processed.channels.map(plane=>plane.buffer)});
 expect(processed.channels.every(plane=>plane.byteLength===0)).toBe(true);
 delivered.channels=delivered.channels.map(plane=>new Float32Array(plane));
 active.onmessage!({data:delivered});
 const result=await pending;expect(result).toBe(delivered);expect(result).toEqual(expected);expect(request.channels).toEqual(before);
 expect(active.terminate).toHaveBeenCalledOnce();expect(active.onmessage).toBeNull();expect(active.onerror).toBeNull();expect(active.onmessageerror).toBeNull();
 controller.abort();late({data:reply()});expect(active.terminate).toHaveBeenCalledOnce();
});

it('copies aliased, offset and shared input planes without detaching retained backing',async()=>{
 vi.stubGlobal('Worker',FakeWorker);const backing=new Float32Array(4802).fill(-.25),plane=backing.subarray(1,4801),shared=new Float32Array(new SharedArrayBuffer(4800*4)).fill(1.75),request={...fixture(),channels:[plane,plane,shared]};
 plane[0]=-0;plane[4799]=2.5;
 const pending=run(request),active=await worker(),[posted,transfer]=active.postMessage.mock.calls[0];
 expect(new Set(transfer).size).toBe(3);expect(transfer).not.toContain(backing.buffer);expect(transfer).not.toContain(shared.buffer);
 for(const copy of posted.channels){expect(copy.byteOffset).toBe(0);expect(copy.byteLength).toBe(copy.buffer.byteLength);expect(copy.buffer).toBeInstanceOf(ArrayBuffer);}
 expect(Object.is(posted.channels[0][0],-0)).toBe(true);expect(posted.channels[1][4799]).toBe(2.5);expect(posted.channels[2][4799]).toBe(1.75);
 structuredClone(posted,{transfer});expect(posted.channels.every(copy=>copy.byteLength===0)).toBe(true);
 expect(backing.length).toBe(4802);expect(Object.is(plane[0],-0)).toBe(true);expect(plane[4799]).toBe(2.5);expect(shared[4799]).toBe(1.75);
 const result={channels:request.channels.map(input=>new Float32Array(input)),repaired:2,skipped:1,peak:2.5};active.onmessage!({data:result});expect(await pending).toBe(result);
});

it('captures channel views, lengths, ranges and settings before cooperative copying yields',async()=>{
 vi.stubGlobal('Worker',FakeWorker);let clock=0;vi.spyOn(performance,'now').mockImplementation(()=>clock+=10);
 const request=fixture(131073),original=request.channels.slice(),savedRanges=request.ranges.map(range=>({...range})),savedSettings={...request.settings},pending=run(request);
 request.channels.splice(0,2,new Float32Array(7));request.ranges[0].start=42;request.ranges.push({start:60,end:100});request.settings.kind='declip';request.settings.ceiling=-12;
 const active=await worker(),[posted]=active.postMessage.mock.calls[0];
 expect(posted.channels).toHaveLength(2);expect(posted.channels[0]).toEqual(original[0]);expect(posted.channels[1]).toEqual(original[1]);
 expect(posted.ranges).toEqual(savedRanges);expect(posted.settings).toEqual(savedSettings);
 const result=reply(131073);active.onmessage!({data:result});expect(await pending).toBe(result);
});

it('rejects a pre-aborted request synchronously before validating or creating a worker',()=>{
 vi.stubGlobal('Worker',FakeWorker);const controller=new AbortController(),reason=new Error('already superseded');controller.abort(reason);
 expect(()=>run({...fixture(),channels:[]},controller.signal)).toThrow(reason);expect(FakeWorker.all).toHaveLength(0);
});

it('cancels cooperative copies with the original reason before constructing any worker',async()=>{
 vi.stubGlobal('Worker',FakeWorker);let clock=0;vi.spyOn(performance,'now').mockImplementation(()=>clock+=10);
 const request=fixture(200000),before=request.channels.map(plane=>plane.slice()),controller=new AbortController(),reason=new Error('copy superseded'),pending=run(request,controller.signal);
 controller.abort(reason);await expect(pending).rejects.toBe(reason);expect(FakeWorker.all).toHaveLength(0);expect(request.channels).toEqual(before);
});

it('refuses detached input during copying without sending incomplete PCM',async()=>{
 vi.stubGlobal('Worker',FakeWorker);let clock=0;vi.spyOn(performance,'now').mockImplementation(()=>clock+=10);
 const request=fixture(131073),pending=run(request);structuredClone(request.channels[0],{transfer:[request.channels[0].buffer]});
 await expect(pending).rejects.toThrow('restoration.invalid');expect(FakeWorker.all).toHaveLength(0);
});

it('terminates active processing, preserves cancellation reason and ignores late competing callbacks',async()=>{
 vi.stubGlobal('Worker',FakeWorker);const controller=new AbortController(),reason=new Error('closed editor'),pending=run(fixture(),controller.signal),active=await worker(),lateMessage=active.onmessage!,lateError=active.onerror!,lateMessageError=active.onmessageerror!;
 controller.abort(reason);await expect(pending).rejects.toBe(reason);
 lateMessage({data:reply()});lateMessage({data:{error:'restoration.noPeaks'}});lateError({preventDefault:vi.fn()});lateMessageError();
 expect(active.terminate).toHaveBeenCalledOnce();expect(active.onmessage).toBeNull();expect(active.onerror).toBeNull();expect(active.onmessageerror).toBeNull();
});

it('closes the cancellation race during worker construction before posting',async()=>{
 vi.stubGlobal('Worker',FakeWorker);const controller=new AbortController();FakeWorker.duringConstruction=()=>controller.abort();
 await expect(run(fixture(),controller.signal)).rejects.toMatchObject({name:'AbortError'});expect(FakeWorker.all).toHaveLength(1);
 expect(FakeWorker.all[0].postMessage).not.toHaveBeenCalled();expect(FakeWorker.all[0].terminate).toHaveBeenCalledOnce();
});

it.each(['onerror','onmessageerror'] as const)('settles %s and ignores late success after cleanup',async event=>{
 vi.stubGlobal('Worker',FakeWorker);const pending=run(),active=await worker(),late=active.onmessage!;
 if(event==='onerror')active.onerror!({preventDefault:vi.fn()});else active.onmessageerror!();
 await expect(pending).rejects.toThrow('restoration.failed');late({data:reply()});expect(active.terminate).toHaveBeenCalledOnce();
});

it('cleans up a transfer failure and preserves a reported no-peaks error',async()=>{
 vi.stubGlobal('Worker',FakeWorker);FakeWorker.postingError=new Error('transfer failed');await expect(run()).rejects.toThrow('transfer failed');expect(FakeWorker.all[0].terminate).toHaveBeenCalledOnce();
 FakeWorker.postingError=undefined;const pending=run(),active=await worker(1);active.onmessage!({data:{error:'restoration.noPeaks'}});
 await expect(pending).rejects.toThrow('restoration.noPeaks');expect(active.terminate).toHaveBeenCalledOnce();
});

it('rejects unavailable worker construction after copying',async()=>{
 vi.stubGlobal('Worker',class{constructor(){throw new Error('worker unavailable');}});await expect(run()).rejects.toThrow('worker unavailable');
});

it.each([
 ['null',()=>null],
 ['undefined',()=>undefined],
 ['primitive',()=>7],
 ['array',()=>[]],
 ['missing result',()=>({})],
 ['invalid error',()=>({error:null})],
 ['empty error',()=>({error:''})],
 ['missing channels',()=>({repaired:0,skipped:0,peak:0})],
 ['wrong channel count',()=>({...reply(),channels:[new Float32Array(4800)]})],
 ['wrong frame count',()=>({...reply(),channels:[new Float32Array(4799),new Float32Array(4800)]})],
 ['wrong plane type',()=>({...reply(),channels:[new Float64Array(4800),new Float32Array(4800)]})],
 ['sparse channels',()=>({...reply(),channels:new Array(2)})],
 ['oversized backing',()=>({...reply(),channels:[new Float32Array(9600).subarray(0,4800),new Float32Array(4800)]})],
 ['offset backing',()=>({...reply(),channels:[new Float32Array(4801).subarray(1),new Float32Array(4800)]})],
 ['shared backing',()=>({...reply(),channels:[new Float32Array(new SharedArrayBuffer(4800*4)),new Float32Array(4800)]})],
 ['aliased channels',()=>{const plane=new Float32Array(4800);return {...reply(),channels:[plane,plane]};}],
 ['missing metadata',()=>({channels:reply().channels})],
 ['fractional repaired count',()=>({...reply(),repaired:.5})],
 ['negative skipped count',()=>({...reply(),skipped:-1})],
 ['unsafe count',()=>({...reply(),repaired:Number.MAX_SAFE_INTEGER+1})],
 ['string count',()=>({...reply(),skipped:'0'})],
 ['nonfinite peak',()=>({...reply(),peak:Infinity})],
 ['negative peak',()=>({...reply(),peak:-1})],
])('rejects a malformed %s reply without leaving the promise pending',async(_name,makeReply)=>{
 vi.stubGlobal('Worker',FakeWorker);const pending=run(),active=await worker();active.onmessage!({data:makeReply()});
 await expect(pending).rejects.toThrow('restoration.failed');expect(active.terminate).toHaveBeenCalledOnce();expect(active.onmessage).toBeNull();
});

it('rejects a returned plane that aliases retained input',async()=>{
 vi.stubGlobal('Worker',FakeWorker);const request=fixture(),pending=run(request),active=await worker();active.onmessage!({data:{...reply(),channels:[request.channels[0],new Float32Array(4800)]}});
 await expect(pending).rejects.toThrow('restoration.failed');expect(active.terminate).toHaveBeenCalledOnce();expect(request.channels[0].length).toBe(4800);
});

it.each([
 ['8-kHz mono source longer than 30 seconds',8000,1,31*8000],
 ['96-kHz eight-channel source',96000,8,9600],
 ['192-kHz stereo source',192000,2,19200],
] as const)('preserves ordinary restoration admission for %s',async(_name,rate,count,frames)=>{
 vi.stubGlobal('Worker',FakeWorker);const request={...fixture(),rate,channels:Array.from({length:count},()=>new Float32Array(frames)),ranges:[{start:0,end:rate/10}],channel:-1};
 const pending=run(request),active=await worker(),[posted]=active.postMessage.mock.calls[0];expect(posted.rate).toBe(rate);expect(posted.channels).toHaveLength(count);expect(posted.channels[0].length).toBe(frames);
 const result={channels:posted.channels.map(plane=>plane.slice()),repaired:0,skipped:0,peak:0};active.onmessage!({data:result});expect(await pending).toBe(result);
});

it('preserves synchronous settings and budget refusals before worker creation',()=>{
 vi.stubGlobal('Worker',FakeWorker);
 expect(()=>run({...fixture(),ranges:[{start:0,end:1}]})).toThrow('restoration.short');
 expect(()=>run({...fixture(),settings:{...DEFAULT_RESTORATION,frequency:NaN}})).toThrow('restoration.invalid');
 expect(()=>run({...fixture(),channels:[new Float32Array(RESTORATION_BYTES/4+1)]})).toThrow('restoration.budget');
 expect(FakeWorker.all).toHaveLength(0);
});
