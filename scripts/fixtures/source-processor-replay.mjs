// Browser-side model workflow. Real Web Audio graphs, restoration/codec workers,
// source publication, Undo and portable reopen; the external helper is synthetic.
import {sourcePluginRecallPlan} from '/src/lib/sourcePluginRecall.ts';
import {renderSourcePluginRecall} from '/src/audio/plugins/SourcePluginRecallRender.ts';
import {commitSourcePluginRecall} from '/src/audio/plugins/SourcePluginRecallCommit.ts';
import {renderSourceFilter} from '/src/audio/engine/SourceFilter.ts';
import {restoreSource,DEFAULT_RESTORATION} from '/src/lib/sourceRestoration.ts';
import {useProjectStore as store} from '/src/stores/projectStore.ts';
import {serializeProject,deserializeProject} from '/src/lib/projectFile.ts';

const check=(condition,message)=>{if(!condition)throw new Error(message);};
const equal=(actual,expected,message)=>check(JSON.stringify(actual)===JSON.stringify(expected),message);
const signal=()=>new AbortController().signal;
const crop=(planes,start,frames)=>planes.map(plane=>plane.subarray(start,start+frames));
const copy=planes=>planes.map(plane=>new Float32Array(plane));
function maxError(actual,expected){
 check(actual.length===expected.length&&actual.every((plane,ch)=>plane.length===expected[ch].length),'PCM dimensions changed');
 let error=0;for(let ch=0;ch<actual.length;ch++)for(let i=0;i<actual[ch].length;i++)error=Math.max(error,Math.abs(actual[ch][i]-expected[ch][i]));
 check(Number.isFinite(error),'Nonfinite PCM');return error;
}
function mask(input,wet,ranges,channel){const result=copy(input);for(let ch=0;ch<input.length;ch++)if(channel<0||channel===ch)for(const range of ranges)result[ch].set(wet[ch].subarray(range.start,range.end),range.start);return result;}
const plugin=(input,gain)=>input.map(plane=>Float32Array.from(plane,(sample,i)=>sample*gain+(i?plane[i-1]*.125:0)));
const recipe={id:'vst3:fixture',name:'Fixture history',parameters:{gain:.75},state:'saved-base',latency:.002};
const restorationParameters=Object.fromEntries(Object.entries(DEFAULT_RESTORATION).filter(([name])=>name!=='kind'));
const chain={version:1,stages:[{id:'high',kind:'highpass',enabled:true,value:80},{id:'low',kind:'lowpass',enabled:true,value:6200},{id:'gain',kind:'gain',enabled:true,value:-3},{id:'clip',kind:'clipper',enabled:true,value:-8},{id:'bypass',kind:'lowpass',enabled:false,value:200}]};

// Independent static graph construction: no SourceFilter/SourceChain renderer is
// called for this reference. Concatenation/scatter is explicit, and disabled
// stages are omitted. The actual replay retains its production bypass graph.
async function graphReference(input,ranges,channel,rate,stages){
 const indices=input.map((_,ch)=>ch).filter(ch=>channel<0||channel===ch),frames=ranges.reduce((count,r)=>count+r.end-r.start,0),context=new OfflineAudioContext(indices.length,frames,rate),buffer=context.createBuffer(indices.length,frames,rate),source=context.createBufferSource();
 for(let ch=0;ch<indices.length;ch++){let offset=0;for(const range of ranges){buffer.getChannelData(ch).set(input[indices[ch]].subarray(range.start,range.end),offset);offset+=range.end-range.start;}}
 source.buffer=buffer;let previous=source;const nodes=[source];
 for(const stage of stages){
  if(!stage.enabled)continue;
  if(stage.kind==='highpass'||stage.kind==='lowpass'){const node=context.createBiquadFilter();node.type=stage.kind;node.frequency.value=stage.value;node.Q.value=20*Math.log10(Math.SQRT1_2);previous.connect(node);previous=node;nodes.push(node);}
  else if(stage.kind==='gain'){const node=context.createGain();node.gain.value=10**(stage.value/20);previous.connect(node);previous=node;nodes.push(node);}
  else{const before=context.createGain(),shape=context.createWaveShaper(),after=context.createGain(),ceiling=10**(stage.value/20);before.gain.value=1/ceiling;shape.curve=Float32Array.from([-1,1]);shape.oversample='none';after.gain.value=ceiling;previous.connect(before);before.connect(shape);shape.connect(after);previous=after;nodes.push(before,shape,after);}
 }
 previous.connect(context.destination);source.start();const rendered=await context.startRendering(),result=copy(input);
 for(let ch=0;ch<indices.length;ch++){let offset=0;for(const range of ranges){const count=range.end-range.start;result[indices[ch]].set(rendered.getChannelData(ch).subarray(offset,offset+count),range.start);offset+=count;}}
 for(const node of nodes)node.disconnect();return result;
}
const filterStages=settings=>[{kind:'highpass',enabled:true,value:settings.highpass},{kind:'lowpass',enabled:true,value:settings.lowpass},{kind:'gain',enabled:true,value:settings.gainDb}];
function operations(channels){return [
 {type:'chain',window:{start:1200,frames:18000},ranges:[{start:0,end:7000},{start:8000,end:18000}],channel:-1,targetDb:-1,chain:structuredClone(chain)},
 {type:'plugin',window:{start:1800,frames:17400},ranges:[{start:0,end:6000},{start:8000,end:17400}],channel:channels-1,targetDb:-1,plugin:structuredClone(recipe)},
 {type:'filter',window:{start:2400,frames:16200},ranges:[{start:0,end:5000},{start:7000,end:16200}],channel:0,targetDb:-1,parameters:{highpass:140,lowpass:5300,gainDb:-2}},
 {type:'dehum',window:{start:3000,frames:14400},ranges:[{start:300,end:6000},{start:7500,end:13800}],channel:-1,targetDb:-1,parameters:{...restorationParameters,frequency:50,harmonics:3,width:2}},
 {type:'spectral',window:{start:3600,frames:13200},ranges:[{start:900,end:5000},{start:7500,end:12000}],channel:channels-1,targetDb:-1,parameters:{...restorationParameters,low:1700,high:2400,reduction:12}},
];}
async function reference(original,ops,rate,gain){
 let pcm=original,start=0,helperInput;
 for(const op of ops){pcm=crop(pcm,op.window.start-start,op.window.frames);start=op.window.start;
  if(op.type==='chain')pcm=await graphReference(pcm,op.ranges,op.channel,rate,op.chain.stages);
  else if(op.type==='filter')pcm=await graphReference(pcm,op.ranges,op.channel,rate,filterStages(op.parameters));
  else if(op.type==='plugin'){helperInput=copy(pcm);pcm=mask(pcm,plugin(pcm,gain),op.ranges,op.channel);}
  else pcm=restoreSource(pcm,op.ranges,rate,op.channel,{...op.parameters,kind:op.type}).channels;
 }
 return {pcm,helperInput};
}
function makeSource(id,planes,rate){const buffer=new AudioBuffer({numberOfChannels:planes.length,length:planes[0].length,sampleRate:rate});planes.forEach((plane,ch)=>buffer.copyToChannel(plane,ch));return {id,name:id,buffer,sampleRate:rate,channels:planes.length,duration:buffer.duration,peaks:{min:new Float32Array([-.5]),max:new Float32Array([.5])}};}
function install(original,derived,ops,rate){
 const initial=store.getInitialState(),end=ops.at(-1).window,clip={id:'clip',trackId:'track',sourceId:derived.id,startTime:.1,sourceOffset:600/rate,duration:(end.frames-1200)/rate,gain:.7,effects:[],fadeInDuration:0,fadeOutDuration:0,fadeInCurve:'linear',fadeOutCurve:'linear',name:'Replay clip',color:'#123456',sourceEdit:{sourceId:original.id,offset:end.start/rate,journal:{version:1,sampleRate:rate,channels:original.channels},operations:structuredClone(ops)}};
 const project={...initial.project,id:'processor-replay',sampleRate:rate,duration:2,tracks:[{id:'track',name:'Track',volume:1,pan:0,muted:false,solo:false,effects:[],segments:[clip,{...structuredClone(clip),id:'sibling',startTime:1}]}]};
 store.setState({...initial,project,sources:new Map([[original.id,original],[derived.id,derived]]),isPlaying:false});store.temporal.getState().clear();return clip;
}
const pcmOf=source=>Array.from({length:source.channels},(_,ch)=>source.buffer.getChannelData(ch));
async function expectHelper(input,rate){await window.processorNative('fixture_expect',{rate,planes:input.map(plane=>Array.from(plane))});}
const statistics=()=>window.processorNative('fixture_stats',{});
const idle=async()=>{const state=await statistics();check(state.transactions===0&&state.outputs===0,'Temporary preview files survived');return state;};

window.processorCases=async()=>{
 const cases=[];
 for(const rate of [44100,48000])for(const channels of [1,2]){
  const raw=Array.from({length:channels},(_,ch)=>Float32Array.from({length:24000},(_,i)=>(.3*Math.sin(2*Math.PI*50*i/rate)+.4*Math.sin(2*Math.PI*2110*i/rate)+.2*Math.sin(2*Math.PI*911*i/rate))*(ch?-.8:1))),original=makeSource('original',raw,rate),ops=operations(channels),saved=await reference(raw,ops,rate,.75),expected=await reference(raw,ops,rate,1.25),derived=makeSource('edited',saved.pcm,rate);
  install(original,derived,ops,rate);const before=store.getState(),plan=sourcePluginRecallPlan(before,'clip',1),changed={...plan.recipe,parameters:{gain:1.25}};await expectHelper(expected.helperInput,rate);
  const prepared=await renderSourcePluginRecall(plan,changed,plan.operation,signal()),repeat=await renderSourcePluginRecall(plan,changed,plan.operation,signal());
  const error=maxError(prepared.pcm,expected.pcm),repeatError=maxError(prepared.pcm,repeat.pcm);check(error<3e-6,'Processor replay differs from independent graph/direct restoration reference');check(repeatError===0,'Fresh replay accumulates processing');check(maxError(pcmOf(original),raw)===0,'Retained original changed');check(maxError(pcmOf(derived),saved.pcm)===0,'Existing derivative changed');
  // Early crop must lose the high-pass/low-pass state before the visible input.
  const first=ops[0],earlyRanges=first.ranges.map(r=>({start:Math.max(0,r.start-600),end:r.end-600})),early=await graphReference(crop(raw,1800,17400),earlyRanges,-1,rate,first.chain.stages),historyDifference=maxError(early,expected.helperInput);check(historyDifference>1e-4,'Fixture cannot distinguish prior full-window history');
  // The graph joins disjoint selections, rather than resetting at each range.
  const firstInput=crop(raw,1200,18000),joined=await graphReference(firstInput,first.ranges,-1,rate,first.chain.stages),separate=copy(firstInput);for(const range of first.ranges){const one=await graphReference(firstInput,[range],-1,rate,first.chain.stages);for(let ch=0;ch<channels;ch++)separate[ch].set(one[ch].subarray(range.start,range.end),range.start);}const joinDifference=maxError(joined,separate);check(joinDifference>1e-4,'Fixture cannot distinguish concatenated range history');
  // Independently verify the production graph preserves dry gaps and channels.
  const selectedChannel=channels-1,actualChain=await renderSourceFilter(firstInput,first.ranges,selectedChannel,rate,{highpass:80,lowpass:16000,gainDb:0,chain},signal()),expectedChain=await graphReference(firstInput,first.ranges,selectedChannel,rate,chain.stages);check(maxError(actualChain,expectedChain)<3e-6,'Production chain differs from independent graph');for(let ch=0;ch<channels;ch++)for(let i=0;i<18000;i++)if(ch!==selectedChannel||i>=7000&&i<8000)check(actualChain[ch][i]===firstInput[ch][i],'Chain changed an unselected sample/channel');
  await commitSourcePluginRecall(plan,prepared,()=>store.getState(),next=>store.setState(next),signal());const after=store.getState(),clip=after.project.tracks[0].segments[0],applied=after.sources.get(clip.sourceId);check(store.temporal.getState().pastStates.length===1,'Apply must publish one Undo');check(after.project.tracks[0].segments[1]===before.project.tracks[0].segments[1],'Sibling changed');check(clip.sourceOffset===plan.clip.sourceOffset&&clip.sourceEdit.offset===plan.clip.sourceEdit.offset,'Source/crop offsets changed');for(const index of [0,2,3,4])equal(clip.sourceEdit.operations[index],ops[index],'Unedited recipe changed');check(maxError(pcmOf(applied),prepared.pcm)===0,'Apply changed prepared PCM');
  store.temporal.getState().undo();check(store.getState().project===before.project,'Undo did not restore old project');store.temporal.getState().redo();check(store.getState().project===after.project,'Redo did not restore replay');
  const loaded=await deserializeProject(serializeProject(after.project,after.sources,'portable'),new OfflineAudioContext(channels,1,rate));const loadedClip=loaded.project.tracks[0].segments[0],loadedPlan=sourcePluginRecallPlan({...loaded,isPlaying:false},'clip',1),reopened=await renderSourcePluginRecall(loadedPlan,loadedPlan.recipe,loadedPlan.operation,signal());check(maxError(pcmOf(loaded.sources.get(loadedClip.sourceId)),prepared.pcm)===0,'Portable reopen changed PCM');equal(loadedClip.sourceEdit,clip.sourceEdit,'Portable reopen changed operation history');check(maxError(reopened.pcm,prepared.pcm)===0,'Reopened history replay differs');await idle();
  cases.push({rate,channels,operations:ops.map(op=>op.type),frames:prepared.pcm[0].length,maxReferenceError:error,repeatError,historyDifference,joinDifference,oneUndoRedo:true,portableReopen:true,unchangedOriginalAndSibling:true});
 }
 return cases;
};

window.processorDeclipping=async()=>{
 const rate=48000,raw=[Float32Array.from({length:12000},(_,i)=>Math.max(-1,Math.min(1,1.5*Math.sin(2*Math.PI*1000*i/rate))))],ops=[{type:'plugin',window:{start:0,frames:12000},ranges:[{start:0,end:12000}],channel:-1,targetDb:-1,plugin:{...recipe,parameters:{gain:1},id:'vst3:plain-gain'}},{type:'declip',window:{start:600,frames:10800},ranges:[{start:100,end:10700}],channel:-1,targetDb:-1,parameters:{...restorationParameters,ceiling:0}}],original=makeSource('original',raw,rate),expected=restoreSource(crop(raw,600,10800),ops[1].ranges,rate,-1,{...ops[1].parameters,kind:'declip'}),derived=makeSource('edited',expected.channels,rate);install(original,derived,ops,rate);const before=store.getState(),plan=sourcePluginRecallPlan(before,'clip');await expectHelper(raw,rate);
 const prepared=await renderSourcePluginRecall(plan,plan.recipe,plan.operation,signal());check(maxError(prepared.pcm,expected.channels)===0,'Declip worker differs from direct reference');check(expected.repaired>0,'Declip fixture has no repaired peaks');let failure='';try{await renderSourcePluginRecall(plan,{...plan.recipe,parameters:{gain:.5}},plan.operation,signal());}catch(error){failure=error.message;}check(failure==='restoration.noPeaks','A changed upstream effect must expose a no-peaks error');check(store.getState().project===before.project&&store.getState().sources===before.sources&&store.temporal.getState().pastStates.length===0,'Failed downstream restoration published state');await idle();return {repaired:expected.repaired,referenceError:0,noPeaksRejected:true,failedReplayUnpublished:true};
};

window.processorCancellation=async()=>{
 const rate=48000,raw=[Float32Array.from({length:24000},(_,i)=>.3*Math.sin(2*Math.PI*50*i/rate))],ops=operations(1),expected=await reference(raw,ops,rate,.75),original=makeSource('original',raw,rate),derived=makeSource('edited',expected.pcm,rate);install(original,derived,ops,rate);const before=store.getState(),plan=sourcePluginRecallPlan(before,'clip');await expectHelper(expected.helperInput,rate);
 const NativeOffline=window.OfflineAudioContext,offlineController=new AbortController();let offlineStarts=0,offlineSettled=0;
 window.OfflineAudioContext=class extends NativeOffline{startRendering(){const result=super.startRendering();offlineStarts++;queueMicrotask(()=>offlineController.abort());return result.then(buffer=>{offlineSettled++;return buffer;});}};
 const beforeOffline=await statistics();let offlineError='';try{await renderSourcePluginRecall(plan,plan.recipe,plan.operation,offlineController.signal);}catch(error){offlineError=error.name;}finally{window.OfflineAudioContext=NativeOffline;}check(offlineStarts===1&&offlineSettled===1&&offlineError==='AbortError','Cancelled Web Audio render must settle before its result is discarded');check((await statistics()).renders===beforeOffline.renders,'Cancelled graph started a later helper');
 const NativeWorker=window.Worker,workerController=new AbortController();let restorationStarts=0,restorationStops=0;
 window.Worker=class extends NativeWorker{constructor(url,options){super(url,options);this.restoration=String(url).includes('sourceRestoration');}postMessage(...args){super.postMessage(...args);if(this.restoration){restorationStarts++;queueMicrotask(()=>workerController.abort());}}terminate(){if(this.restoration)restorationStops++;super.terminate();}};
 let workerError='';try{await renderSourcePluginRecall(plan,plan.recipe,plan.operation,workerController.signal);}catch(error){workerError=error.name;}finally{window.Worker=NativeWorker;}
 check(restorationStarts===1&&restorationStops===1&&workerError==='AbortError','In-flight restoration worker was not terminated');check(store.getState().project===before.project&&store.getState().sources===before.sources&&store.temporal.getState().pastStates.length===0,'Cancellation published state');await idle();return {offlineStarts,offlineSettled,offlineResultDiscardedAfterCompletion:true,restorationStarts,restorationStops,workerTerminated:true,noPublication:true};
};
window.fixtureReady=true;
