import {createSourceChain,sourceChainAtRate} from './SourceChain';
import type {SourceChainRecipe} from '../../lib/sourceChainRecipe';
import {sampleRanges,type SampleRange} from '../../lib/sourceEditing';
import {SOURCE_REPLAY_CHUNK_FRAMES,sourceReplayCheckpoint} from '../../lib/sourceReplayPcm';

export interface SourceFilterSettings {highpass:number;lowpass:number;gainDb:number;chain?:SourceChainRecipe}
export const DEFAULT_SOURCE_FILTER:SourceFilterSettings={highpass:80,lowpass:16000,gainDb:0};
export function legacySourceChain(settings:SourceFilterSettings):SourceChainRecipe {
 return {version:1,stages:[{id:'filter-highpass',kind:'highpass',enabled:true,value:settings.highpass},{id:'filter-lowpass',kind:'lowpass',enabled:true,value:settings.lowpass},{id:'filter-level',kind:'gain',enabled:true,value:settings.gainDb}]};
}

export function sourceFilterSettings(settings:SourceFilterSettings,rate:number):SourceFilterSettings {
 if(!Number.isFinite(rate)||rate<8000||rate>192000||!Number.isFinite(settings.highpass)||!Number.isFinite(settings.lowpass)||!Number.isFinite(settings.gainDb)||settings.highpass<20||settings.highpass>2000||settings.lowpass<200||settings.lowpass>20000||settings.gainDb< -24||settings.gainDb>0)throw new Error('sourceEditor.invalidPcm');
 return {...settings,...(settings.chain?{chain:sourceChainAtRate(settings.chain,rate)}:{}),highpass:Math.min(settings.highpass,rate*.49),lowpass:Math.min(settings.lowpass,rate*.49)};
}

/** One persistent, zero-lookahead graph. Bypass keeps both filter histories running. */
export function createSourceFilter(ctx:BaseAudioContext,output:AudioNode,settings:SourceFilterSettings,bypass=false){
 const values=sourceFilterSettings(settings,ctx.sampleRate);
 if(values.chain){const graph=createSourceChain(ctx,output,values.chain,bypass);return {...graph,update:(next:SourceFilterSettings,original=false)=>{if(!next.chain)throw new Error('sourceChain.topology');graph.update(sourceChainAtRate(next.chain,ctx.sampleRate),original);}};}
 const nodes:AudioNode[]=[],own=<T extends AudioNode>(node:T)=>{nodes.push(node);return node;};
 let closed=false;
 const close=()=>{if(closed)return;closed=true;for(const node of nodes)node.disconnect();};
 try{
 const input=own(ctx.createGain()),high=own(ctx.createBiquadFilter()),low=own(ctx.createBiquadFilter()),level=own(ctx.createGain()),wet=own(ctx.createGain()),dry=own(ctx.createGain());
 high.type='highpass';low.type='lowpass';// Web Audio pass-filter Q is expressed in dB.
 high.Q.value=low.Q.value=20*Math.log10(Math.SQRT1_2);
 high.frequency.value=values.highpass;low.frequency.value=values.lowpass;level.gain.value=10**(values.gainDb/20);wet.gain.value=bypass?0:1;dry.gain.value=bypass?1:0;
 input.connect(high);high.connect(low);low.connect(level);level.connect(wet);wet.connect(output);input.connect(dry);dry.connect(output);
 return {input,update:(next:SourceFilterSettings,original=false)=>{if(closed)return;const v=sourceFilterSettings(next,ctx.sampleRate),at=ctx.currentTime;high.frequency.setTargetAtTime(v.highpass,at,.01);low.frequency.setTargetAtTime(v.lowpass,at,.01);level.gain.setTargetAtTime(10**(v.gainDb/20),at,.005);wet.gain.setTargetAtTime(original?0:1,at,.005);dry.gain.setTargetAtTime(original?1:0,at,.005);},close};
 }catch(error){close();throw error;}
}

/** Validate before allocation; budgets include the full retained-source copy and render scratch. */
export function sourceFilterRenderPlan(channels:Float32Array[],ranges:SampleRange[],channel:number,rate:number,settings:SourceFilterSettings,budgetBytes=256*1024*1024){
 sourceFilterSettings(settings,rate);
 const length=channels[0]?.length??0,selected=sampleRanges(ranges,length),frames=selected.reduce((n,r)=>n+r.end-r.start,0),indices=channels.map((_,i)=>i).filter(i=>channel<0||channel===i);
 if(!length||channels.some(c=>c.length!==length)||!Number.isInteger(channel)||channel< -1||channel>=channels.length||!frames)throw new Error('sourceEditor.select');
 const allocationBytes=(length*channels.length+frames*indices.length*4)*4;
 if(frames>rate*120||allocationBytes>budgetBytes||indices.length>2)throw new Error('sourceFilter.limit');
 return {selected,frames,indices,allocationBytes};
}

/** Same static graph as audition; join selections once, then scatter into a retained-source copy. */
export async function renderSourceFilter(channels:Float32Array[],ranges:SampleRange[],channel:number,rate:number,settings:SourceFilterSettings,signal:AbortSignal,budgetBytes=256*1024*1024):Promise<Float32Array[]>{
 signal.throwIfAborted();
 // Capture the request before cooperative work yields to controls or another
 // source selection. Retained PCM itself remains immutable during this pass.
 const inputs=channels.slice(),savedSettings=sourceFilterSettings(settings,rate),{selected,frames,indices}=sourceFilterRenderPlan(inputs,ranges,channel,rate,savedSettings,budgetBytes);
 // Validation/copy loops yield between bounded chunks so waveform work cannot monopolize the UI.
 const chunk=SOURCE_REPLAY_CHUNK_FRAMES,checkpoint=sourceReplayCheckpoint(signal);
 for(const index of indices){
  const input=inputs[index];
  for(const range of selected)for(let from=range.start;from<range.end;from+=chunk){
   const end=Math.min(range.end,from+chunk);
   for(let i=from;i<end;i++)if(!Number.isFinite(input[i]))throw new Error('sourceEditor.invalidPcm');
   await checkpoint();
  }
 }
 signal.throwIfAborted();
 // Fill Web Audio's input directly. Keeping another concatenated PCM copy
 // across startRendering would retain a full selected window unnecessarily.
 // Validate first so bad samples never allocate an offline context or graph.
 const ctx=new OfflineAudioContext(indices.length,frames,rate),buffer=ctx.createBuffer(indices.length,frames,rate);
 for(let index=0;index<indices.length;index++){
  const input=inputs[indices[index]];let offset=0;
  for(const range of selected)for(let from=range.start;from<range.end;from+=chunk){
   const end=Math.min(range.end,from+chunk);
   buffer.copyToChannel(input.subarray(from,end) as Float32Array<ArrayBuffer>,index,offset);offset+=end-from;await checkpoint();
  }
 }
 signal.throwIfAborted();
 const source=ctx.createBufferSource();let graph:ReturnType<typeof createSourceFilter>|undefined;
 try{
  graph=createSourceFilter(ctx,ctx.destination,savedSettings);
  source.buffer=buffer;source.connect(graph.input);source.start();
  const output=await ctx.startRendering();signal.throwIfAborted();
  const rendered=indices.map((_,index)=>output.getChannelData(index));
  // Validate the complete joined render before allocating or assembling its
  // independently owned result. Invalid output cannot disappear behind a mask.
  for(const plane of rendered){
   if(!(plane instanceof Float32Array)||plane.length!==frames)throw new Error('sourceEditor.invalidPcm');
   for(let from=0;from<frames;from+=chunk){
    const end=Math.min(frames,from+chunk);
    for(let i=from;i<end;i++)if(!Number.isFinite(plane[i]))throw new Error('sourceEditor.invalidPcm');
    await checkpoint();
   }
  }
  const result=inputs.map(c=>new Float32Array(c.length));
  // Selected samples are written once from the render. Copy only their dry
  // complement, plus the full unselected channels, rather than overwriting a
  // complete dry copy. Keep independent buffers and the conservative budget.
  for(let ch=0;ch<inputs.length;ch++){
   const wetRanges=indices.includes(ch)?selected:[];let from=0;
   for(let index=0;index<=wetRanges.length;index++){
    const end=wetRanges[index]?.start??inputs[ch].length;
    for(;from<end;from+=chunk){
     result[ch].set(inputs[ch].subarray(from,Math.min(end,from+chunk)),from);await checkpoint();
    }
    from=wetRanges[index]?.end??inputs[ch].length;
   }
  }
  for(let index=0;index<indices.length;index++){
   let offset=0;
   for(const range of selected)for(let from=range.start;from<range.end;from+=chunk){
    const end=Math.min(range.end,from+chunk),count=end-from;
    result[indices[index]].set(rendered[index].subarray(offset,offset+count),from);offset+=count;await checkpoint();
   }
  }
  signal.throwIfAborted();return result;
 }finally{source.disconnect();graph?.close();}
}
