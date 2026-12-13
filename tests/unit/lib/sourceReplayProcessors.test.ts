import {expect,it} from 'vitest';
import {sourcePluginRecallPlan} from '../../../src/lib/sourcePluginRecall';
import {replayProcessorFixture,type ReplayProcessorKind} from '../../fixtures/sourceReplayProcessors';

const kinds:ReplayProcessorKind[]=['chain','filter','dehum','spectral','declip'];
it.each(kinds.flatMap(kind=>[44100,48000].flatMap(rate=>[1,2].map(channels=>({kind,rate,channels})))))('admits complete $kind history at $rate Hz and $channels channels',({kind,rate,channels})=>{
 const f=replayProcessorFixture(kind,rate,channels),plan=sourcePluginRecallPlan(f.state,'clip');
 expect(plan.mixed).toBe(true);expect(plan.firstWindow).toEqual({start:1200,frames:6000});expect(plan.outputFrames).toBe(4800);expect(plan.operations[0]).toEqual(f.processor);
});

it.each(['highpass','lowpass','gainDb'])('requires the saved filter %s instead of supplying a default',key=>{
 const f=replayProcessorFixture('filter');delete f.processor.parameters![key];expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow('sourceRecall.format');
});
it.each(['frequency','harmonics','width','low','high','reduction','ceiling'])('requires the current restoration payload field %s',key=>{
 const f=replayProcessorFixture('spectral');delete f.processor.parameters![key];expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow('sourceRecall.format');
});
it.each(['filter','dehum','spectral','declip'] as const)('rejects unknown and nonfinite %s parameters',kind=>{
 const f=replayProcessorFixture(kind);f.processor.parameters!.futureStrength=1;expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow('sourceRecall.format');delete f.processor.parameters!.futureStrength;
 const key=kind==='filter'?'gainDb':'ceiling';f.processor.parameters![key]=NaN;expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow('sourceRecall.format');
});
it.each(['missing','version','stage','unknownRecipe','unknownStage','mixedPayload','tooMany','duplicateId'])('rejects an unverifiable chain: %s',kind=>{
 const f=replayProcessorFixture('chain'),chain=f.processor.chain!;
 if(kind==='missing')delete f.processor.chain;
 if(kind==='version')Object.assign(chain,{version:2});
 if(kind==='stage')Object.assign(chain.stages[0],{kind:'future-filter'});
 if(kind==='unknownRecipe')Object.assign(chain,{oversample:2});
 if(kind==='unknownStage')Object.assign(chain.stages[0],{q:.7});
 if(kind==='mixedPayload')f.processor.parameters={gainDb:-6};
 if(kind==='tooMany')chain.stages=Array.from({length:7},(_,i)=>({...chain.stages[0],id:String(i)}));
 if(kind==='duplicateId')chain.stages[1].id=chain.stages[0].id;
 expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow('sourceRecall.');
});
it('allows inactive restoration settings that the ordinary UI can retain',()=>{
 const f=replayProcessorFixture('dehum');Object.assign(f.processor.parameters!,{low:2200,high:1800,ceiling:6});expect(()=>sourcePluginRecallPlan(f.state,'clip')).not.toThrow();
 f.processor.type='spectral';expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow('restoration.band');
});
it.each([
 {kind:'filter' as const,parameters:{highpass:0},error:'sourceEditor.invalidPcm'},
 {kind:'dehum' as const,parameters:{frequency:80},error:'restoration.invalid'},
 {kind:'dehum' as const,parameters:{harmonics:1.5},error:'restoration.invalid'},
 {kind:'spectral' as const,parameters:{high:1801},error:'restoration.band'},
 {kind:'declip' as const,parameters:{ceiling:6},error:'restoration.invalid'},
])('checks saved $kind active parameter limits before rendering',({kind,parameters,error})=>{
 const fixture=replayProcessorFixture(kind);Object.assign(fixture.processor.parameters!,parameters);expect(()=>sourcePluginRecallPlan(fixture.state,'clip')).toThrow(error);
});
it.each(['dehum','spectral'] as const)('applies %s range/context admission before the first helper',kind=>{
 const f=replayProcessorFixture(kind,48000,2,false);f.processor.ranges=[{start:100,end:200}];expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow(kind==='dehum'?'restoration.short':'restoration.band');
});
it('retains the accumulated de-hum context limit even within the eight-operation, 30-second history',()=>{
 const f=replayProcessorFixture('dehum');f.original.buffer=f.make(48000*30);f.processor.window={start:0,frames:48000*30};
 f.processor.ranges=Array.from({length:64},(_,i)=>({start:96000+i*15000,end:97000+i*15000}));
 expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow('restoration.short');
});
it('does not broaden existing format, journal or operation-count bounds',()=>{
 const f=replayProcessorFixture('filter');f.clip.sourceEdit!.operations.unshift(...Array.from({length:7},()=>structuredClone(f.operations[0])));expect(()=>sourcePluginRecallPlan(f.state,'clip')).toThrow('sourceRecall.replayLimited');
 const missing=replayProcessorFixture('chain');delete missing.clip.sourceEdit!.journal;expect(()=>sourcePluginRecallPlan(missing.state,'clip')).toThrow('sourceRecall.mixed');
 const rate=replayProcessorFixture('filter',96000);expect(()=>sourcePluginRecallPlan(rate.state,'clip')).toThrow('sourceRecall.format');
 const manyChannels=replayProcessorFixture('spectral',48000,3);expect(()=>sourcePluginRecallPlan(manyChannels.state,'clip')).toThrow('sourceRecall.format');
});
