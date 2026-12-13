import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {encodeSourceChannelsWav,encodeSourceChannelsWavBytes} from '../../../src/lib/wavExport';
import {encodeAudioBufferToWav,type BitDepth} from '../../../src/audio/utils/audioBufferUtils';
import type {CodecJob} from '../../../src/lib/codecProtocol';

const mocks=vi.hoisted(()=>({run:vi.fn()}));
vi.mock('../../../src/lib/codecClient',()=>({runCodec:mocks.run}));
type WavJob=Extract<CodecJob,{type:'wav'}>;
let encoded:ArrayBuffer,posted:WavJob,delivered:WavJob,transfers:Transferable[];
function audio(channels:Float32Array[],sampleRate:number){
 return {numberOfChannels:channels.length,length:channels[0].length,sampleRate,getChannelData:(ch:number)=>channels[ch]} as AudioBuffer;
}
function encodeTransferred(job:WavJob,transfer:Transferable[]){
 posted=job;transfers=[...transfer];
 // Exercise actual detachment of the copied planes. The encoder reads the
 // transferred sample views, just as the real codec worker does.
 delivered=structuredClone(job,{transfer});
 const pcm=delivered.channelData.map(bytes=>new Float32Array(bytes));
 encoded=encodeAudioBufferToWav(audio(pcm,delivered.sampleRate),delivered.bitDepth as BitDepth,delivered.mode==='ieee-float');
 return {type:'encoded' as const,bytes:encoded};
}
beforeEach(()=>{mocks.run.mockReset();mocks.run.mockImplementation(async(job:WavJob,transfer:Transferable[])=>encodeTransferred(job,transfer));});
afterEach(()=>vi.restoreAllMocks());

it.each([8000,44100,48000,96000,192000].flatMap(rate=>[1,2].map(channels=>({rate,channels}))))('returns the owned $rate Hz / $channels-channel float WAV with the same bytes as source storage',async({rate,channels})=>{
 const samples=[new Float32Array([0,-0,1.25,-1.5,.125,1e-30]),new Float32Array([-0,0,-2.5,3.75,-.25,-1e-30])].slice(0,channels);
 const before=samples.map(plane=>plane.slice()),controller=new AbortController();
 const baseline=new Uint8Array(await (await encodeSourceChannelsWav(samples,rate,controller.signal)).arrayBuffer());
 mocks.run.mockClear();
 const result=await encodeSourceChannelsWavBytes(samples,rate,controller.signal);
 expect(result).toBe(encoded);expect(new Uint8Array(result)).toEqual(baseline);
 expect(mocks.run).toHaveBeenCalledOnce();expect(mocks.run.mock.calls[0][2]).toBe(controller.signal);
 expect(posted.mode).toBe('ieee-float');expect(posted.bitDepth).toBe(32);
 expect(posted.channelData.every(bytes=>bytes.byteLength===0)).toBe(true);
 expect(new Set(transfers).size).toBe(channels);
 for(let ch=0;ch<channels;ch++){
  expect(transfers).not.toContain(samples[ch].buffer);
  expect(samples[ch]).toEqual(before[ch]);
 }
 // Independently inspect the clock and interleaving, including signed zero
 // and headroom that would be lost by an integer/clamped encoding path.
 const view=new DataView(result);
 expect(view.getUint16(20,true)).toBe(3);expect(view.getUint16(22,true)).toBe(channels);
 expect(view.getUint32(24,true)).toBe(rate);expect(view.getUint16(34,true)).toBe(32);
 expect(view.getUint32(44,true)).toBe(samples[0].length);
 expect(view.getUint32(52,true)).toBe(samples[0].length*channels*4);
 for(let frame=0;frame<samples[0].length;frame++)for(let ch=0;ch<channels;ch++){
  expect(Object.is(view.getFloat32(56+(frame*channels+ch)*4,true),samples[ch][frame])).toBe(true);
 }
});

it.each(['offset subviews','aliased plane','shared memory'] as const)('copies %s into distinct transferable planes without detaching or changing retained samples',async layout=>{
 const frames=65539,backing=layout==='shared memory'?new SharedArrayBuffer((frames*2+8)*4):new ArrayBuffer((frames*2+8)*4);
 const whole=new Float32Array(backing);
 for(let i=0;i<whole.length;i++)whole[i]=(i%97-48)/16;
 const first=new Float32Array(backing,12,frames),second=layout==='aliased plane'?first:new Float32Array(backing,(frames+5)*4,frames);
 const samples=[first,second],before=whole.slice(),expected=encodeAudioBufferToWav(audio(samples,48000),32,true);
 const result=await encodeSourceChannelsWavBytes(samples,48000,new AbortController().signal);
 expect(new Uint8Array(result)).toEqual(new Uint8Array(expected));
 expect(result).toBe(encoded);expect(whole).toEqual(before);
 expect(samples.every(plane=>plane.length===frames)).toBe(true);
 expect(transfers).toHaveLength(2);expect(new Set(transfers).size).toBe(2);expect(transfers).not.toContain(backing);
 expect(posted.channelData.every(bytes=>bytes.byteLength===0)).toBe(true);
 expect(delivered.channelData.every(bytes=>bytes.byteLength===frames*4)).toBe(true);
});

it('retains the original channel references and lengths when the caller replaces its list during a copy yield',async()=>{
 let clock=0;vi.spyOn(performance,'now').mockImplementation(()=>clock+=10);
 const samples=[new Float32Array(65539).fill(1.25),new Float32Array(65539).fill(-.5)];
 const originals=[...samples],expected=encodeAudioBufferToWav(audio(originals,48000),32,true);
 const pending=encodeSourceChannelsWavBytes(samples,48000,new AbortController().signal);
 samples[0]=new Float32Array(1);samples[1]=new Float32Array(2);samples.push(new Float32Array(3));
 expect(new Uint8Array(await pending)).toEqual(new Uint8Array(expected));
 expect(originals[0][65538]).toBe(1.25);expect(originals[1][65538]).toBe(-.5);
});

it('rejects pre-aborted input before submitting any codec work',async()=>{
 const controller=new AbortController();controller.abort();
 await expect(encodeSourceChannelsWavBytes([new Float32Array([.25])],48000,controller.signal)).rejects.toMatchObject({name:'AbortError'});
 expect(mocks.run).not.toHaveBeenCalled();
});

it('cancels while snapshotting without transferring any retained or partial input',async()=>{
 let clock=0;vi.spyOn(performance,'now').mockImplementation(()=>clock+=10);
 const samples=[new Float32Array(200000).fill(.25),new Float32Array(200000).fill(-.5)],controller=new AbortController();
 const pending=encodeSourceChannelsWavBytes(samples,48000,controller.signal);controller.abort();
 await expect(pending).rejects.toMatchObject({name:'AbortError'});
 expect(mocks.run).not.toHaveBeenCalled();
 expect(samples.map(plane=>plane.length)).toEqual([200000,200000]);
 expect(samples[0][0]).toBe(.25);expect(samples[0][199999]).toBe(.25);
 expect(samples[1][0]).toBe(-.5);expect(samples[1][199999]).toBe(-.5);
});

it('discards a successful codec reply when cancellation arrives before it resumes',async()=>{
 const controller=new AbortController(),samples=[new Float32Array([.25,-.5])];
 mocks.run.mockImplementation(async(job:WavJob,transfer:Transferable[])=>{
  const result=encodeTransferred(job,transfer);controller.abort();return result;
 });
 await expect(encodeSourceChannelsWavBytes(samples,48000,controller.signal)).rejects.toMatchObject({name:'AbortError'});
 expect(samples[0]).toEqual(new Float32Array([.25,-.5]));
 expect(posted.channelData[0].byteLength).toBe(0);
});

it('propagates an encoder failure without mutating retained input',async()=>{
 const samples=[new Float32Array([.25,-.5])];mocks.run.mockRejectedValue(new Error('codec failed'));
 await expect(encodeSourceChannelsWavBytes(samples,48000,new AbortController().signal)).rejects.toThrow('codec failed');
 expect(samples[0]).toEqual(new Float32Array([.25,-.5]));
});

it.each([NaN,Infinity,-Infinity])('preserves finite-sample rejection for %s in the complete source window',async value=>{
 const samples=[new Float32Array([.25,.5]),new Float32Array([-.25,value])];
 await expect(encodeSourceChannelsWavBytes(samples,48000,new AbortController().signal)).rejects.toThrow('Non-finite source PCM');
 expect(samples[0]).toEqual(new Float32Array([.25,.5]));expect(Object.is(samples[1][1],value)).toBe(true);
});

it.each([
 ['missing response',()=>null],
 ['decoded response',()=>({type:'decoded',channelData:[],sampleRate:48000})],
 ['missing bytes',()=>({type:'encoded'})],
 ['typed-array bytes',()=>({type:'encoded',bytes:new Uint8Array(64)})],
 ['shared bytes',()=>({type:'encoded',bytes:new SharedArrayBuffer(64)})],
 ['truncated bytes',()=>({type:'encoded',bytes:new ArrayBuffer(63)})],
 ['oversized bytes',()=>({type:'encoded',bytes:new ArrayBuffer(65)})],
] as const)('rejects a malformed %s instead of passing its storage to native staging',async(_name,result)=>{
 mocks.run.mockImplementation(async()=>result());
 const samples=[new Float32Array([.25,-.5])];
 await expect(encodeSourceChannelsWavBytes(samples,48000,new AbortController().signal)).rejects.toThrow('Unexpected source WAV response');
 expect(samples[0]).toEqual(new Float32Array([.25,-.5]));
});
