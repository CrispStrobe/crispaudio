import {beforeEach,expect,it,vi} from 'vitest';
import {replayProcessorFixture} from '../../fixtures/sourceReplayProcessors';
import {sourcePluginRecallPlan,sourcePluginRecallCommit} from '../../../src/lib/sourcePluginRecall';
import {renderSourcePluginRecall} from '../../../src/audio/plugins/SourcePluginRecallRender';
import {restoreSource,type RestorationSettings} from '../../../src/lib/sourceRestoration';
import {validateSourceJournalAudio} from '../../../src/lib/sourceEditJournal';
import type {NativeSourceInput} from '../../../src/audio/engine/NativeSourceAudition';
import type {SampleRange} from '../../../src/lib/sourceEditing';

const {pass,filter,restoration}=vi.hoisted(()=>({pass:vi.fn(),filter:vi.fn(),restoration:vi.fn()}));
vi.mock('../../../src/audio/engine/SourcePluginWaveform',async original=>({...await original<object>(),renderSourcePluginPass:pass}));
vi.mock('../../../src/audio/engine/SourceFilter',async original=>({...await original<object>(),renderSourceFilter:filter}));
vi.mock('../../../src/lib/runSourceRestoration',()=>({runSourceRestoration:restoration}));
function maskedGain(pcm:Float32Array[],ranges:SampleRange[],channel:number,gain:number){
 return pcm.map((input,ch)=>{const output=new Float32Array(input);if(channel<0||channel===ch)for(const range of ranges)for(let i=range.start;i<range.end;i++)output[i]=input[i]*gain;return output;});
}
const pluginPass=(input:NativeSourceInput)=>({pcm:input.channels.map(c=>Float32Array.from(c,v=>v*input.effect.parameters.gain)),latency:.002});
beforeEach(()=>{
 pass.mockReset().mockImplementation(async input=>pluginPass(input));
 filter.mockReset().mockImplementation(async (pcm,ranges,channel)=>maskedGain(pcm,ranges,channel,.5));
 restoration.mockReset().mockImplementation(async (pcm,ranges,rate,channel,settings)=>restoreSource(pcm,ranges,rate,channel,settings));
});

it.each(['chain','filter'] as const)('sends the complete %s window and its exact selection to the existing renderer before the next crop',async kind=>{
 const f=replayProcessorFixture(kind),before=f.original.buffer.getChannelData(0).slice();f.processor.channel=1;f.plugin.channel=0;
 const plan=sourcePluginRecallPlan(f.state,'clip'),prepared=await renderSourcePluginRecall(plan,{...plan.recipe,parameters:{gain:.75}},plan.operation,new AbortController().signal);
 const full=Array.from({length:2},(_,ch)=>f.original.buffer.getChannelData(ch).subarray(1200,7200)),preceding=maskedGain(full,f.processor.ranges,1,.5),cropped=preceding.map(c=>c.subarray(1200));
 expect(filter).toHaveBeenCalledOnce();expect(filter.mock.calls[0][0]).toEqual(full);expect(filter.mock.calls[0][1]).toEqual(f.processor.ranges);expect(filter.mock.calls[0][2]).toBe(1);expect(filter.mock.calls[0][3]).toBe(48000);
 expect(filter.mock.calls[0][4]).toEqual(kind==='chain'?{highpass:80,lowpass:16000,gainDb:0,chain:f.processor.chain}:f.processor.parameters);
 expect(pass.mock.calls[0][0].channels).toEqual(cropped);expect(prepared.pcm).toEqual(maskedGain(cropped,f.plugin.ranges,0,.75));expect(f.original.buffer.getChannelData(0)).toEqual(before);
});

it.each(['dehum','spectral'] as const)('retains the full %s context preceding the later plug-in window and preserves unselected audio',async kind=>{
 const f=replayProcessorFixture(kind);f.processor.channel=1;f.plugin.channel=0;
 const plan=sourcePluginRecallPlan(f.state,'clip'),raw=Array.from({length:2},(_,ch)=>f.original.buffer.getChannelData(ch).subarray(1200,7200)),settings={...f.processor.parameters,kind} as RestorationSettings;
 const preceding=restoreSource(raw,f.processor.ranges,48000,1,settings).channels,cropped=preceding.map(c=>c.subarray(1200)),prepared=await renderSourcePluginRecall(plan,plan.recipe,plan.operation,new AbortController().signal);
 expect(restoration).toHaveBeenCalledOnce();expect(restoration.mock.calls[0].slice(0,5)).toEqual([raw,f.processor.ranges,48000,1,settings]);expect(pass.mock.calls[0][0].channels).toEqual(cropped);expect(prepared.pcm).toEqual(maskedGain(cropped,f.plugin.ranges,0,.5));
 expect(prepared.pcm[1].slice(1600,2000)).toEqual(f.original.buffer.getChannelData(1).slice(4000,4400));
});

it.each([44100,48000])('runs restoration after the edited %i Hz effect and retains settings through replacement and repeat recall',async rate=>{
 const f=replayProcessorFixture('spectral',rate,1,false),plan=sourcePluginRecallPlan(f.state,'clip'),recipe={...plan.recipe,parameters:{gain:.75}},raw=[f.original.buffer.getChannelData(0).subarray(1200,7200)],upstream=maskedGain(raw,f.plugin.ranges,f.plugin.channel,.75).map(c=>c.subarray(1200)),settings={...f.processor.parameters,kind:'spectral'} as RestorationSettings;
 const expected=restoreSource(upstream,f.processor.ranges,rate,f.processor.channel,settings).channels,prepared=await renderSourcePluginRecall(plan,recipe,plan.operation,new AbortController().signal);
 expect(prepared.pcm).toEqual(expected);expect(restoration.mock.calls[0][0]).toEqual(upstream);const buffer=f.make(4800);prepared.pcm.forEach((pcm,ch)=>buffer.copyToChannel(pcm,ch));
 const next=sourcePluginRecallCommit(plan,prepared,{...f.source,id:'replayed',buffer},f.state),edit=next.project.tracks[0].segments[0].sourceEdit!;
 expect(edit.operations[1]).toEqual(f.processor);expect(edit.operations[0].plugin).toMatchObject({parameters:{gain:.75},latency:.002});expect(next.project.tracks[0].segments[1]).toBe(f.state.project.tracks[0].segments[1]);expect(()=>validateSourceJournalAudio(next.project,next.sources)).not.toThrow();
 const again=sourcePluginRecallPlan(next,'clip'),repeated=await renderSourcePluginRecall(again,recipe,again.operation,new AbortController().signal);expect(repeated.pcm).toEqual(prepared.pcm);
});

it('aborts the complete history if an edited upstream gain removes downstream reconstructable peaks',async()=>{
 const f=replayProcessorFixture('declip',48000,1,false),original=f.original.buffer.getChannelData(0);
 for(let i=0;i<original.length;i++)original[i]=Math.max(-.5,Math.min(.5,.8*Math.sin(2*Math.PI*997*i/48000)));
 f.plugin.ranges=[{start:0,end:6000}];f.processor.ranges=[{start:0,end:4800}];f.processor.parameters!.ceiling=20*Math.log10(.5);
 f.operations.push({...structuredClone(f.plugin),window:{start:2400,frames:4800},ranges:[{start:0,end:4800}]});
 const plan=sourcePluginRecallPlan(f.state,'clip',0),valid=await renderSourcePluginRecall(plan,{...plan.recipe,parameters:{gain:1}},plan.operation,new AbortController().signal);
 expect(valid.pcm[0].some(v=>Math.abs(v)>.25)).toBe(true);pass.mockClear();restoration.mockClear();
 await expect(renderSourcePluginRecall(plan,{...plan.recipe,parameters:{gain:.5}},plan.operation,new AbortController().signal)).rejects.toThrow('restoration.noPeaks');
 expect(pass).toHaveBeenCalledOnce();expect(restoration).toHaveBeenCalledOnce();expect(f.source.buffer.getChannelData(0)[0]).toBe(3);expect(f.plugin.plugin!.parameters.gain).toBe(.5);
});

it.each(['filter','spectral'] as const)('discards a late %s result after cancellation before the next plug-in starts',async kind=>{
 const f=replayProcessorFixture(kind),plan=sourcePluginRecallPlan(f.state,'clip'),controller=new AbortController();let finish!:(value:unknown)=>void;
 const processor=kind==='filter'?filter:restoration;processor.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const pending=renderSourcePluginRecall(plan,plan.recipe,plan.operation,controller.signal);expect(processor).toHaveBeenCalledOnce();controller.abort();
 const pcm=Array.from({length:2},()=>new Float32Array(6000));finish(kind==='filter'?pcm:{channels:pcm,repaired:0,skipped:0,peak:0});
 await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(pass).not.toHaveBeenCalled();expect(f.source.buffer.getChannelData(0)[0]).toBe(3);
});

it.each(['filter','spectral'] as const)('rejects malformed or nonfinite %s output even outside the final crop',async kind=>{
 for(const damage of ['channels','frames','nan']){
  const f=replayProcessorFixture(kind),plan=sourcePluginRecallPlan(f.state,'clip'),pcm=Array.from({length:2},()=>new Float32Array(6000));
  if(damage==='channels')pcm.pop();if(damage==='frames')pcm[1]=new Float32Array(5999);if(damage==='nan')pcm[0][0]=NaN;
  (kind==='filter'?filter:restoration).mockResolvedValueOnce(kind==='filter'?pcm:{channels:pcm,repaired:0,skipped:0,peak:0});
  await expect(renderSourcePluginRecall(plan,plan.recipe,plan.operation,new AbortController().signal)).rejects.toThrow('sourceRecall.format');expect(pass).not.toHaveBeenCalled();
 }
});

it('validates an unsupported downstream setting before allocating any earlier processor or helper',()=>{
 const f=replayProcessorFixture('spectral',48000,2,false);f.processor.parameters!.futureDspMode=1;
 expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow('sourceRecall.format');expect(pass).not.toHaveBeenCalled();expect(filter).not.toHaveBeenCalled();expect(restoration).not.toHaveBeenCalled();
});
