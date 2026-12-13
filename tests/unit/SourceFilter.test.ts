import {afterEach,expect,it,vi} from 'vitest';
import {createSourceFilter,DEFAULT_SOURCE_FILTER,renderSourceFilter,sourceFilterSettings} from '../../src/audio/engine/SourceFilter';

afterEach(()=>vi.unstubAllGlobals());

function offlineFilter(options:{copy?:()=>void;render?:()=>Promise<void>}={}){
 const nodes:{disconnect:ReturnType<typeof vi.fn>}[]=[],input:Float32Array[][]=[];
 const node=()=>{const value={connect:vi.fn(),disconnect:vi.fn(),start:vi.fn(),buffer:null,frequency:{value:0},gain:{value:0},Q:{value:0},type:''};nodes.push(value);return value;};
 const startRendering=vi.fn();
 vi.stubGlobal('OfflineAudioContext',class{
  destination={};sampleRate:number;planes:Float32Array[]=[];
  constructor(_channels:number,_frames:number,rate:number){this.sampleRate=rate;}
  createGain=node;createBiquadFilter=node;createBufferSource=node;
  createBuffer(channels:number,frames:number){
   this.planes=Array.from({length:channels},()=>new Float32Array(frames));const planes=this.planes;input.push(planes);
   return {copyToChannel:(pcm:Float32Array,ch:number,start=0)=>{planes[ch].set(pcm,start);options.copy?.();}};
  }
  startRendering=async()=>{startRendering();await options.render?.();return {getChannelData:(ch:number)=>Float32Array.from(this.planes[ch],(v,i)=>2*v+i)};};
 });
 return {nodes,input,startRendering};
}

it('updates a persistent graph without reconnecting nodes and keeps dry/wet histories for smooth bypass',()=>{
 const nodes:{disconnect:ReturnType<typeof vi.fn>;connect:ReturnType<typeof vi.fn>;frequency:{value:number;setTargetAtTime:ReturnType<typeof vi.fn>};gain:{value:number;setTargetAtTime:ReturnType<typeof vi.fn>};Q:{value:number};type:string}[]=[],create=()=>{const node={disconnect:vi.fn(),connect:vi.fn(),frequency:{value:0,setTargetAtTime:vi.fn()},gain:{value:0,setTargetAtTime:vi.fn()},Q:{value:0},type:''};nodes.push(node);return node;},ctx={sampleRate:48000,currentTime:3,createGain:create,createBiquadFilter:create};
 const graph=createSourceFilter(ctx as unknown as BaseAudioContext,{} as AudioNode,DEFAULT_SOURCE_FILTER);
 expect(nodes).toHaveLength(6);expect(nodes[1].type).toBe('highpass');expect(nodes[2].type).toBe('lowpass');expect(nodes[1].Q.value).toBeCloseTo(-3.0102999566);
 const connections=nodes.map(n=>n.connect.mock.calls.length);graph.update({highpass:200,lowpass:4000,gainDb:-6},true);
 expect(nodes[1].frequency.setTargetAtTime).toHaveBeenCalledWith(200,3,.01);expect(nodes[3].gain.setTargetAtTime).toHaveBeenCalledWith(10**(-6/20),3,.005);expect(nodes[4].gain.setTargetAtTime).toHaveBeenCalledWith(0,3,.005);expect(nodes[5].gain.setTargetAtTime).toHaveBeenCalledWith(1,3,.005);expect(nodes.map(n=>n.connect.mock.calls.length)).toEqual(connections);
 graph.close();graph.close();expect(nodes.every(n=>n.disconnect.mock.calls.length===1)).toBe(true);graph.update(DEFAULT_SOURCE_FILTER);expect(nodes[1].frequency.setTargetAtTime).toHaveBeenCalledTimes(1);
});

it('caps filter frequencies below Nyquist and rejects invalid settings',()=>{
 expect(sourceFilterSettings(DEFAULT_SOURCE_FILTER,8000).lowpass).toBe(3920);
 for(const settings of [{...DEFAULT_SOURCE_FILTER,gainDb:1},{...DEFAULT_SOURCE_FILTER,highpass:NaN},{...DEFAULT_SOURCE_FILTER,lowpass:Infinity}])expect(()=>sourceFilterSettings(settings,48000)).toThrow();
});

it('checks cancellation and memory/duration/channel budgets before allocating offline audio',async()=>{
 const controller=new AbortController();controller.abort();await expect(renderSourceFilter([new Float32Array(10)],[{start:0,end:10}],-1,48000,DEFAULT_SOURCE_FILTER,controller.signal)).rejects.toMatchObject({name:'AbortError'});
 await expect(renderSourceFilter([new Float32Array(960001)],[{start:0,end:960001}],-1,8000,DEFAULT_SOURCE_FILTER,new AbortController().signal)).rejects.toThrow('sourceFilter.limit');
 await expect(renderSourceFilter(Array.from({length:3},()=>new Float32Array(10)),[{start:0,end:10}],-1,48000,DEFAULT_SOURCE_FILTER,new AbortController().signal)).rejects.toThrow('sourceFilter.limit');
 await expect(renderSourceFilter([new Float32Array(10)],[{start:0,end:10}],2,48000,DEFAULT_SOURCE_FILTER,new AbortController().signal)).rejects.toThrow('sourceEditor.select');
});

it('cancels chunked source validation before allocating an offline graph and preserves source PCM',async()=>{
 const input=new Float32Array(200000).fill(.25),controller=new AbortController(),rendering=renderSourceFilter([input],[{start:0,end:input.length}],-1,48000,DEFAULT_SOURCE_FILTER,controller.signal);controller.abort();await expect(rendering).rejects.toMatchObject({name:'AbortError'});expect(input.every(v=>v===.25)).toBe(true);
});
it('rejects nonfinite selected PCM during chunked validation before creating an offline context',async()=>{
 const input=new Float32Array(200000);input[150000]=NaN;await expect(renderSourceFilter([input],[{start:0,end:input.length}],-1,48000,DEFAULT_SOURCE_FILTER,new AbortController().signal)).rejects.toThrow('sourceEditor.invalidPcm');
});

it('joins the selected channel once and scatters its complete render across disjoint ranges without changing originals',async()=>{
 const mock=offlineFilter(),channels=[Float32Array.from([1,2,3,4,5,6,7,8]),Float32Array.from([10,20,30,40,50,60,70,80])],before=channels.map(c=>c.slice());
 const result=await renderSourceFilter(channels,[{start:5,end:7},{start:1,end:3},{start:2,end:4}],1,48000,DEFAULT_SOURCE_FILTER,new AbortController().signal);
 expect(mock.input).toEqual([[Float32Array.from([20,30,40,60,70])]]);
 expect(result).toEqual([before[0],Float32Array.from([10,40,61,82,50,123,144,80])]);expect(channels).toEqual(before);
 expect(result.every((plane,index)=>plane.buffer!==channels[index].buffer)).toBe(true);
 expect(mock.startRendering).toHaveBeenCalledOnce();expect(mock.nodes).toHaveLength(7);expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===1)).toBe(true);
});

it('cancels while filling offline input before starting a graph or changing retained samples',async()=>{
 const controller=new AbortController(),mock=offlineFilter({copy:()=>controller.abort()}),input=new Float32Array(200000).fill(.25);
 await expect(renderSourceFilter([input],[{start:0,end:input.length}],-1,48000,DEFAULT_SOURCE_FILTER,controller.signal)).rejects.toMatchObject({name:'AbortError'});
 expect(mock.startRendering).not.toHaveBeenCalled();expect(mock.nodes).toHaveLength(0);expect(input.every(v=>v===.25)).toBe(true);
});

it('waits for an active offline render before discarding its cancelled result and closing the graph',async()=>{
 let finish!:()=>void,started!:()=>void;const active=new Promise<void>(resolve=>{started=resolve;}),render=new Promise<void>(resolve=>{finish=resolve;});
 const controller=new AbortController(),mock=offlineFilter({render:()=>{started();return render;}}),input=Float32Array.from([.1,.2,.3,.4]),before=input.slice();
 const pending=renderSourceFilter([input],[{start:0,end:4}],-1,48000,DEFAULT_SOURCE_FILTER,controller.signal);await active;
 controller.abort();expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===0)).toBe(true);finish();
 await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(input).toEqual(before);expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===1)).toBe(true);
});

it('closes the offline graph after a rendering failure',async()=>{
 const mock=offlineFilter({render:async()=>{throw new Error('render failed');}});
 await expect(renderSourceFilter([new Float32Array(4)],[{start:0,end:4}],-1,48000,DEFAULT_SOURCE_FILTER,new AbortController().signal)).rejects.toThrow('render failed');
 expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===1)).toBe(true);
});
