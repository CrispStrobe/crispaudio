import {afterEach,expect,it,vi} from 'vitest';
import {createSourceFilter,DEFAULT_SOURCE_FILTER,renderSourceFilter,sourceFilterSettings,type SourceFilterSettings} from '../../src/audio/engine/SourceFilter';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

type NodeKind='source'|'gain'|'biquad';
function offlineFilter(options:{copy?:()=>void;render?:()=>Promise<void>;rendered?:(planes:Float32Array[])=>Float32Array[];failCreate?:{kind:NodeKind;occurrence:number};failConnect?:number;failStart?:boolean}={}){
 const nodes:{kind:NodeKind;disconnect:ReturnType<typeof vi.fn>;gain:{value:number};frequency:{value:number}}[]=[],input:Float32Array[][]=[],creates=new Map<NodeKind,number>();let connections=0;
 const node=(kind:NodeKind)=>{
  const occurrence=(creates.get(kind)??0)+1;creates.set(kind,occurrence);
  if(options.failCreate?.kind===kind&&options.failCreate.occurrence===occurrence)throw new Error('node creation failed');
  const value={kind,connect:vi.fn(()=>{if(++connections===options.failConnect)throw new Error('node connection failed');}),disconnect:vi.fn(),start:vi.fn(()=>{if(options.failStart)throw new Error('source start failed');}),buffer:null,frequency:{value:0},gain:{value:0},Q:{value:0},type:''};nodes.push(value);return value;
 };
 const startRendering=vi.fn();
 vi.stubGlobal('OfflineAudioContext',class{
  destination={};sampleRate:number;planes:Float32Array[]=[];
  constructor(_channels:number,_frames:number,rate:number){this.sampleRate=rate;}
  createGain=()=>node('gain');createBiquadFilter=()=>node('biquad');createBufferSource=()=>node('source');
  createBuffer(channels:number,frames:number){
   this.planes=Array.from({length:channels},()=>new Float32Array(frames));const planes=this.planes;input.push(planes);
   return {copyToChannel:(pcm:Float32Array,ch:number,start=0)=>{planes[ch].set(pcm,start);options.copy?.();}};
  }
  startRendering=async()=>{startRendering();await options.render?.();const planes=options.rendered?.(this.planes)??this.planes.map(plane=>Float32Array.from(plane,(v,i)=>2*v+i));return {sampleRate:this.sampleRate,length:planes[0]?.length??0,numberOfChannels:planes.length,getChannelData:(ch:number)=>planes[ch]};};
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

it('writes selected and dry samples only once while preserving signed zero, headroom and independent channel buffers',async()=>{
 const wet=Float32Array.from([-0,2.5,-1.5,.25,0]),channels=[Float32Array.from([-0,1.25,-2,3,4,0,-0,8]),Float32Array.from([-.5,-0,1,2,-3,4,5,6])],before=channels.map(plane=>plane.slice());
 const mock=offlineFilter({rendered:()=>[wet]}),writes:{target:Float32Array;offset:number;length:number}[]=[],set=Float32Array.prototype.set;
 vi.spyOn(Float32Array.prototype,'set').mockImplementation(function(this:Float32Array,source:ArrayLike<number>,offset=0){writes.push({target:this,offset,length:source.length});return set.call(this,source,offset);});
 const result=await renderSourceFilter(channels,[{start:5,end:7},{start:1,end:3},{start:2,end:4}],0,48000,DEFAULT_SOURCE_FILTER,new AbortController().signal);
 expect(result[0]).toEqual(Float32Array.from([-0,-0,2.5,-1.5,4,.25,0,8]));expect(result[1]).toEqual(before[1]);expect(channels).toEqual(before);
 const backings=[...channels,wet,...result].map(plane=>plane.buffer);expect(new Set(backings).size).toBe(backings.length);
 for(const plane of result){
  const counts=new Uint8Array(plane.length);
  for(const write of writes.filter(write=>write.target===plane))for(let i=write.offset;i<write.offset+write.length;i++)counts[i]++;
  expect(Array.from(counts)).toEqual(Array(plane.length).fill(1));
 }
 expect(Object.is(result[0][0],-0)).toBe(true);expect(Object.is(result[0][1],-0)).toBe(true);expect(Object.is(result[1][1],-0)).toBe(true);
 expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===1)).toBe(true);
});

it.each([false,true])('captures channel views, normalized ranges and %s chain settings before yielding',async chain=>{
 const mock=offlineFilter(),left=Float32Array.from([1,2,3,4]),right=Float32Array.from([10,20,30,40]),channels=[left,right],ranges=[{start:0,end:4}],settings:SourceFilterSettings={...DEFAULT_SOURCE_FILTER,gainDb:-6,...(chain?{chain:{version:1,stages:[{id:'gain',kind:'gain',enabled:true,value:-6}]}}:{})};
 const pending=renderSourceFilter(channels,ranges,-1,48000,settings,new AbortController().signal);
 // The first cooperative validation checkpoint has yielded. New UI request
 // containers must not change this already admitted pass or its budget.
 channels[0]=Float32Array.from([99,98]);channels.push(new Float32Array(4));ranges[0].start=2;settings.gainDb=-18;
 if(settings.chain){settings.chain.stages[0].value=-18;settings.chain.stages.push({id:'extra',kind:'gain',enabled:true,value:-12});}
 const result=await pending;
 expect(mock.input).toEqual([[left,right]]);expect(result).toEqual([Float32Array.from([2,5,8,11]),Float32Array.from([20,41,62,83])]);
 expect(mock.nodes.some(node=>node.kind==='gain'&&node.gain.value===10**(-6/20))).toBe(true);
 expect(mock.nodes.some(node=>node.kind==='gain'&&node.gain.value===10**(-18/20))).toBe(false);
 expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===1)).toBe(true);
});

it.each(['nonfinite','short','long'] as const)('rejects %s rendered PCM before any output assembly',async malformed=>{
 let returned=false,postRenderWrites=0;const set=Float32Array.prototype.set;
 const mock=offlineFilter({rendered:planes=>{
  const last=malformed==='short'?new Float32Array(3):malformed==='long'?new Float32Array(5):Float32Array.from([0,0,0,Infinity]);
  returned=true;return [planes[0],last];
 }});
 vi.spyOn(Float32Array.prototype,'set').mockImplementation(function(this:Float32Array,source:ArrayLike<number>,offset=0){if(returned)postRenderWrites++;return set.call(this,source,offset);});
 await expect(renderSourceFilter([new Float32Array(8),new Float32Array(8)],[{start:2,end:6}],-1,48000,DEFAULT_SOURCE_FILTER,new AbortController().signal)).rejects.toThrow('sourceEditor.invalidPcm');
 expect(postRenderWrites).toBe(0);expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===1)).toBe(true);
});

it.each(['dry','scatter'] as const)('cancels during bounded %s output copies without changing retained samples',async stage=>{
 const frames=65536*3+9,input=new Float32Array(frames).fill(.25),before=input.slice(),controller=new AbortController();let returned=false;
 const mock=offlineFilter({rendered:planes=>{returned=true;return planes.map(plane=>plane.slice());}}),writes:number[]=[],set=Float32Array.prototype.set;
 vi.spyOn(Float32Array.prototype,'set').mockImplementation(function(this:Float32Array,source:ArrayLike<number>,offset=0){
  set.call(this,source,offset);if(returned){writes.push(source.length);controller.abort();}
 });
 const ranges=stage==='dry'?[{start:65536*2,end:65536*2+5}]:[{start:0,end:frames}];
 await expect(renderSourceFilter([input],ranges,-1,48000,DEFAULT_SOURCE_FILTER,controller.signal)).rejects.toMatchObject({name:'AbortError'});
 expect(writes).toHaveLength(1);expect(writes[0]).toBeGreaterThan(0);expect(writes[0]).toBeLessThanOrEqual(65536);
 expect(input).toEqual(before);expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===1)).toBe(true);
});

it('scatters joined ranges and copies their dry complement exactly across chunk boundaries',async()=>{
 const frames=65536*3+19,input=Float32Array.from({length:frames},(_,i)=>(i%37-18)/8),ranges=[{start:2,end:65536+3},{start:65536*2-2,end:frames-3}],before=input.slice();
 const mock=offlineFilter({rendered:planes=>planes.map(plane=>Float32Array.from(plane,value=>-value))});
 const [result]=await renderSourceFilter([input],ranges,-1,48000,DEFAULT_SOURCE_FILTER,new AbortController().signal);
 let wrong=0;for(let i=0;i<frames;i++){const selected=ranges.some(range=>i>=range.start&&i<range.end);if(!Object.is(result[i],selected?-input[i]:input[i]))wrong++;}
 expect(wrong).toBe(0);expect(input).toEqual(before);expect(result.buffer).not.toBe(input.buffer);expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===1)).toBe(true);
});

it.each([
 {name:'legacy gain creation',chain:false,failCreate:{kind:'gain' as const,occurrence:2}},
 {name:'legacy biquad creation',chain:false,failCreate:{kind:'biquad' as const,occurrence:2}},
 {name:'legacy connection',chain:false,failConnect:4},
 {name:'chain second initial gain',chain:true,failCreate:{kind:'gain' as const,occurrence:2}},
 {name:'chain third initial gain',chain:true,failCreate:{kind:'gain' as const,occurrence:3}},
 {name:'chain stage biquad',chain:true,failCreate:{kind:'biquad' as const,occurrence:1}},
 {name:'chain connection',chain:true,failConnect:5},
 {name:'source connection',chain:false,failConnect:8},
 {name:'source start',chain:false,failStart:true},
])('disconnects every created node after $name failure',async options=>{
 const mock=offlineFilter(options),settings:SourceFilterSettings={...DEFAULT_SOURCE_FILTER,...(options.chain?{chain:{version:1,stages:[{id:'hp',kind:'highpass',enabled:true,value:120}]}}:{})};
 await expect(renderSourceFilter([new Float32Array(4)],[{start:0,end:4}],-1,48000,settings,new AbortController().signal)).rejects.toThrow(/failed/);
 expect(mock.startRendering).not.toHaveBeenCalled();expect(mock.nodes.length).toBeGreaterThan(0);expect(mock.nodes.every(node=>node.disconnect.mock.calls.length===1)).toBe(true);
});
