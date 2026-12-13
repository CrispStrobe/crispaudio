import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {renderSourcePluginPreview,sourcePluginPreviewPlan,type SourcePluginPreviewInput} from '../../../src/audio/plugins/SourcePluginPreview';
import {renderSourcePluginWaveform,sourcePluginWaveformPlan} from '../../../src/audio/engine/SourcePluginWaveform';
import {encodeAudioBufferToWav} from '../../../src/audio/utils/audioBufferUtils';

const mocks=vi.hoisted(()=>({invoke:vi.fn(),read:vi.fn(),remove:vi.fn(),stat:vi.fn(),encode:vi.fn(),decode:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke:mocks.invoke}));
vi.mock('@tauri-apps/plugin-fs',()=>({readFile:mocks.read,remove:mocks.remove,stat:mocks.stat}));
vi.mock('../../../src/lib/wavExport',()=>({encodeSourceChannelsWavBytes:mocks.encode}));
// mediaJob stays real: late helper replies must pass through its discard path.
const fixture=(rate=48000,channels=2):SourcePluginPreviewInput=>({
 channels:Array.from({length:channels},(_,ch)=>Float32Array.from([9,1.25,-.5,.125,0,-1.5,9]).subarray(1,6).map(v=>ch?-v:v)),sampleRate:rate,
 effect:{instanceId:'preview',pluginId:'vst3:fixture',name:'Fixture',format:'VST3',enabled:true,bypass:false,state:'restored-base',parameters:{gain:.5}},
});
let current:SourcePluginPreviewInput,processed:Float32Array[],metadata:{path:string;frames:number;sampleRate:number;latency:number};
function audio(pcm:Float32Array[],rate:number){return {sampleRate:rate,length:pcm[0].length,numberOfChannels:pcm.length,getChannelData:(ch:number)=>pcm[ch]} as AudioBuffer;}
function wav(pcm=processed,rate=current.sampleRate){return new Uint8Array(encodeAudioBufferToWav(audio(pcm,rate),32,true));}
function defer<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};}
function setup(rate=48000,channels=2){
 current=fixture(rate,channels);processed=current.channels.map(c=>Float32Array.from(c,v=>v*2));
 metadata={path:'/helper/output.wav',frames:5,sampleRate:rate,latency:.025};
}
beforeEach(()=>{
 vi.resetAllMocks();setup();
 mocks.encode.mockImplementation(async(channels:Float32Array[],rate:number)=>encodeAudioBufferToWav(audio(channels,rate),32,true));
 mocks.invoke.mockImplementation(async(command:string)=>command==='audio_unit_plugin'?metadata:command==='recording_conversion_write'?'/owned/input.wav':command==='cancel_media_job'?true:undefined);
 mocks.stat.mockImplementation(async()=>({isFile:true,size:wav().byteLength}));mocks.read.mockImplementation(async()=>wav());mocks.remove.mockResolvedValue(undefined);
 mocks.decode.mockImplementation(async()=>audio(processed,current.sampleRate));
 vi.stubGlobal('OfflineAudioContext',class {decodeAudioData=mocks.decode;});
});
afterEach(()=>vi.unstubAllGlobals());

it.each([8000,44100,48000,96000,192000].flatMap(rate=>[1,2].map(channels=>({rate,channels}))))('stages and returns the exact $rate Hz / $channels-channel window without retaining files or DSP history',async({rate,channels})=>{
 setup(rate,channels);const original=current.channels.map(c=>c.slice()),result=await renderSourcePluginPreview(current,new AbortController().signal);
 expect(result).toEqual({pcm:processed,latency:.025});expect(result).not.toHaveProperty('state');expect(current.channels).toEqual(original);
 expect(mocks.encode).toHaveBeenCalledWith(current.channels,rate,expect.any(AbortSignal));
 const request=mocks.invoke.mock.calls.find(([command])=>command==='audio_unit_plugin')![1].request;
 expect(request).toEqual({id:'vst3:fixture',path:'/owned/input.wav',offset:0,duration:5/rate,parameters:{gain:.5},state:'restored-base',bypass:false});
 expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('/helper/output.wav');
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
 expect(mocks.invoke.mock.calls.some(([command])=>['persist_recording','recording_conversion_protect'].includes(command))).toBe(false);
});

it('consumes owned WAV bytes and returns the private decoded planes without another full-window copy',async()=>{
 const encoded=wav(),original=current.channels.map(c=>c.slice()),expected=processed.map(c=>c.slice());
 mocks.read.mockResolvedValue(encoded);
 mocks.decode.mockImplementation(async(bytes:ArrayBuffer)=>{
  expect(bytes).toBe(encoded.buffer);
  expect(new Uint8Array(bytes)).toEqual(wav());
  // Match decodeAudioData's transfer semantics, rather than only testing
  // argument identity against a decoder mock that never detaches anything.
  structuredClone(bytes,{transfer:[bytes]});
  return audio(processed,current.sampleRate);
 });
 const result=await renderSourcePluginPreview(current,new AbortController().signal);
 expect(encoded.byteLength).toBe(0);expect(result.pcm).toEqual(expected);
 result.pcm.forEach((plane,ch)=>{expect(plane).toBe(processed[ch]);expect(plane.buffer).not.toBe(current.channels[ch].buffer);});
 expect(current.channels).toEqual(original);
 expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('/helper/output.wav');
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
});

it('stages the exact codec-owned input bytes without a Blob snapshot or readback',async()=>{
 const encoded=encodeAudioBufferToWav(audio(current.channels,current.sampleRate),32,true),reference=new Uint8Array(encoded).slice(),original=current.channels.map(c=>c.slice());
 mocks.encode.mockResolvedValue(encoded);
 mocks.invoke.mockImplementation(async(command:string,bytes:Uint8Array)=>{
  if(command==='recording_conversion_write'){
   expect(bytes).toBeInstanceOf(Uint8Array);expect(bytes.buffer).toBe(encoded);expect(bytes).toEqual(reference);
   // Only the private WAV may be consumed. No retained source backing reaches IPC.
   structuredClone(bytes,{transfer:[bytes.buffer]});return '/owned/input.wav';
  }
  return command==='audio_unit_plugin'?metadata:undefined;
 });
 await renderSourcePluginPreview(current,new AbortController().signal);
 expect(encoded.byteLength).toBe(0);expect(current.channels).toEqual(original);
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
});

it.each(['short','over budget'] as const)('rejects %s encoded input before opening a transaction',async kind=>{
 mocks.encode.mockResolvedValue(new ArrayBuffer(kind==='short'?43:sourcePluginPreviewPlan(current).maxFileBytes+1));
 await expect(renderSourcePluginPreview(current,new AbortController().signal)).rejects.toThrow('input file exceeds');
 expect(mocks.invoke).not.toHaveBeenCalled();expect(mocks.remove).not.toHaveBeenCalled();
});

it('releases the queue after an encoding failure without creating owned files',async()=>{
 mocks.encode.mockRejectedValueOnce(new Error('encoding failed'));
 await expect(renderSourcePluginPreview(current,new AbortController().signal)).rejects.toThrow('encoding failed');
 expect(mocks.invoke).not.toHaveBeenCalled();expect(mocks.remove).not.toHaveBeenCalled();
 await renderSourcePluginWaveform(current,new AbortController().signal);
 expect(mocks.encode).toHaveBeenCalledTimes(2);
 expect(mocks.invoke.mock.calls.filter(([command])=>command==='recording_conversion_begin')).toHaveLength(1);
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
});

it('discards late encoded input after cancellation and lets the next owner render',async()=>{
 const held=defer<ArrayBuffer>(),controller=new AbortController();mocks.encode.mockReturnValueOnce(held.promise);
 const first=renderSourcePluginPreview(current,controller.signal),rejected=expect(first).rejects.toMatchObject({name:'AbortError'});
 await vi.waitFor(()=>expect(mocks.encode).toHaveBeenCalledOnce());
 const second=renderSourcePluginWaveform(current,new AbortController().signal);controller.abort();await Promise.resolve();
 expect(mocks.encode).toHaveBeenCalledOnce();expect(mocks.invoke).not.toHaveBeenCalled();
 held.resolve(encodeAudioBufferToWav(audio(current.channels,current.sampleRate),32,true));await rejected;await second;
 expect(mocks.encode).toHaveBeenCalledTimes(2);
 expect(mocks.invoke.mock.calls.filter(([command])=>command==='recording_conversion_begin')).toHaveLength(1);
 expect(mocks.invoke.mock.calls.filter(([command])=>command==='audio_unit_plugin')).toHaveLength(1);
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
});

it.each(['offset view','oversized backing','shared memory'] as const)('isolates %s encoded bytes before decoding without detaching or changing the backing',async kind=>{
 const reference=wav(),offset=kind==='offset view'?4:0,size=reference.length+(kind==='shared memory'?0:8);
 const backing=kind==='shared memory'?new SharedArrayBuffer(size):new ArrayBuffer(size),whole=new Uint8Array(backing);
 whole.fill(0x5a);const encoded=new Uint8Array(backing,offset,reference.length);encoded.set(reference);const before=whole.slice();
 mocks.read.mockResolvedValue(encoded);
 mocks.decode.mockImplementation(async(bytes:ArrayBuffer)=>{
  expect(bytes).toBeInstanceOf(ArrayBuffer);expect(bytes).not.toBe(backing);expect(new Uint8Array(bytes)).toEqual(reference);
  structuredClone(bytes,{transfer:[bytes]});return audio(processed,current.sampleRate);
 });
 const result=await renderSourcePluginPreview(current,new AbortController().signal);
 expect(result.pcm).toEqual(processed);expect(whole).toEqual(before);expect(encoded.byteLength).toBe(reference.length);
 expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('/helper/output.wav');
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
});

it('keeps ordinary duration/rate/state admission separate from automatic snapshots',()=>{
 const long={...fixture(192000),channels:[new Float32Array(192000*120),new Float32Array(192000*120)]};
 expect(sourcePluginPreviewPlan(long).maxFileBytes).toBeLessThan(256*1024*1024);
 expect(()=>sourcePluginWaveformPlan(long)).toThrow('snapshot');
 const wide={...fixture(),effect:{...current.effect,state:'x'.repeat(1048577),parameters:Object.fromEntries(Array.from({length:1024},(_,i)=>[`parameter-${i}`,i]))}};
 expect(sourcePluginPreviewPlan(wide).frames).toBe(5);expect(()=>sourcePluginWaveformPlan(wide)).toThrow('snapshot');
});

it('rejects invalid source shape, rate, duration and non-finite parameters before staging',async()=>{
 const invalid=[{...current,sampleRate:7999},{...current,sampleRate:192001},{...current,sampleRate:44100.5},{...current,channels:[]},{...current,channels:[new Float32Array()]},{...current,channels:[new Float32Array(1),new Float32Array(2)]},{...current,channels:[...current.channels,current.channels[0]]},{...current,sampleRate:8000,channels:[new Float32Array(960001)]},{...current,effect:{...current.effect,parameters:{gain:NaN}}},{...current,effect:{...current.effect,parameterAutomation:{gain:{min:0,max:1,points:[]}}}}];
 for(const value of invalid)await expect(renderSourcePluginPreview(value,new AbortController().signal)).rejects.toThrow();
 expect(mocks.encode).not.toHaveBeenCalled();expect(mocks.invoke).not.toHaveBeenCalled();
});

it.each(['rate','frames','channels','corrupt'] as const)('rejects an actual WAV with changed %s even when helper metadata is correct',async kind=>{
 mocks.read.mockImplementation(async()=>kind==='corrupt'?new Uint8Array(56):wav(kind==='frames'?processed.map(c=>c.subarray(0,4)):kind==='channels'?[processed[0]]:processed,kind==='rate'?44100:48000));
 await expect(renderSourcePluginPreview(current,new AbortController().signal)).rejects.toThrow();
 expect(mocks.decode).not.toHaveBeenCalled();expect(mocks.remove).toHaveBeenCalledWith('/helper/output.wav');
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
});

it.each(['rate','frames','latency'] as const)('rejects changed helper %s before reading the output',async kind=>{
 metadata={...metadata,...(kind==='rate'?{sampleRate:44100}:kind==='frames'?{frames:6}:{latency:NaN})};
 await expect(renderSourcePluginPreview(current,new AbortController().signal)).rejects.toThrow('format');
 expect(mocks.read).not.toHaveBeenCalled();expect(mocks.remove).toHaveBeenCalledWith('/helper/output.wav');
});

it('rejects non-finite decoded output without publishing or retaining either file',async()=>{
 mocks.decode.mockResolvedValue(audio(processed.map(c=>Float32Array.from(c,()=>NaN)),48000));
 await expect(renderSourcePluginPreview(current,new AbortController().signal)).rejects.toThrow('PCM');
 expect(mocks.remove).toHaveBeenCalledWith('/helper/output.wav');expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
});

it.each(['recording_conversion_begin','recording_conversion_write'])('rolls back a late successful %s after cancellation without starting the helper',async stage=>{
 const controller=new AbortController();mocks.invoke.mockImplementation(async command=>{if(command===stage)controller.abort();return command==='recording_conversion_write'?'/owned/input.wav':undefined;});
 await expect(renderSourcePluginPreview(current,controller.signal)).rejects.toMatchObject({name:'AbortError'});
 expect(mocks.invoke.mock.calls.some(([command])=>command==='audio_unit_plugin')).toBe(false);
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
});

it('removes a successful late helper output through the real mediaJob discard callback',async()=>{
 const held=defer<typeof metadata>(),controller=new AbortController();mocks.invoke.mockImplementation(async command=>command==='audio_unit_plugin'?held.promise:command==='recording_conversion_write'?'/owned/input.wav':true);
 const pass=renderSourcePluginPreview(current,controller.signal),rejected=expect(pass).rejects.toMatchObject({name:'AbortError'});
 await vi.waitFor(()=>expect(mocks.invoke.mock.calls.some(([command])=>command==='audio_unit_plugin')).toBe(true));
 controller.abort();held.resolve(metadata);await rejected;
 expect(mocks.read).not.toHaveBeenCalled();expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('/helper/output.wav');
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
});

it.each(['helper','read','decode','remove'] as const)('finishes input ownership after a %s failure',async stage=>{
 if(stage==='helper')mocks.invoke.mockImplementation(async command=>{if(command==='audio_unit_plugin')throw new Error('helper failure');return command==='recording_conversion_write'?'/owned/input.wav':undefined;});
 if(stage==='read')mocks.read.mockRejectedValue(new Error('read failure'));
 if(stage==='decode')mocks.decode.mockRejectedValue(new Error('decode failure'));
 if(stage==='remove')mocks.remove.mockRejectedValue(new Error('remove failure'));
 await expect(renderSourcePluginPreview(current,new AbortController().signal)).rejects.toThrow(`${stage} failure`);
 expect(mocks.invoke).toHaveBeenLastCalledWith('recording_conversion_finish',{token:expect.any(String),keep:false});
 if(stage!=='helper')expect(mocks.remove).toHaveBeenCalledWith('/helper/output.wav');
});

it('joins ordinary input cleanup before a waiting waveform allocates, and skips aborted ordinary waiters',async()=>{
 const finish=defer<void>();let held=false;
 mocks.invoke.mockImplementation(async command=>{if(command==='recording_conversion_finish'&&!held){held=true;return finish.promise;}return command==='audio_unit_plugin'?metadata:command==='recording_conversion_write'?'/owned/input.wav':undefined;});
 const first=renderSourcePluginPreview(current,new AbortController().signal);
 await vi.waitFor(()=>expect(held).toBe(true));
 const aborted=new AbortController(),second=renderSourcePluginPreview(current,aborted.signal),rejected=expect(second).rejects.toMatchObject({name:'AbortError'});
 const third=renderSourcePluginWaveform(current,new AbortController().signal);aborted.abort();await Promise.resolve();
 expect(mocks.encode).toHaveBeenCalledOnce();finish.resolve();await first;await rejected;await third;
 expect(mocks.encode).toHaveBeenCalledTimes(2);
 expect(mocks.invoke.mock.calls.filter(([command])=>command==='recording_conversion_finish')).toHaveLength(2);
});
