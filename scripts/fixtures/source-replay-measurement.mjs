// Imported by measure-source-replay.mjs against the selected production root.
// Generated resident PCM and a synthetic external helper; no microphone/device.
import {sourcePluginRecallPlan} from '/src/lib/sourcePluginRecall.ts';
import {renderSourcePluginRecall} from '/src/audio/plugins/SourcePluginRecallRender.ts';
import {DEFAULT_RESTORATION} from '/src/lib/sourceRestoration.ts';

let fixture,prepared;
const check=(value,message)=>{if(!value)throw new Error(message);};
const recipe={id:'vst3:measurement-gain',name:'Measurement gain',parameters:{gain:.75},state:'measurement-initial-state',latency:0};
const restoration=Object.fromEntries(Object.entries(DEFAULT_RESTORATION).filter(([key])=>key!=='kind'));
const stages=[
 {id:'high',kind:'highpass',enabled:true,value:80},
 {id:'low',kind:'lowpass',enabled:true,value:8000},
 {id:'gain',kind:'gain',enabled:true,value:-3},
 {id:'clip',kind:'clipper',enabled:true,value:-6},
 {id:'bypass-high',kind:'highpass',enabled:false,value:200},
 {id:'bypass-low',kind:'lowpass',enabled:false,value:2400},
];

function operations(profile){
 const frames=profile.rate*profile.seconds;
 const kinds=profile.workload==='utilities'
  ?['normalize','dc','invert','plugin','fade',profile.channels===2?'swap':'invert',profile.channels===2?'mono':'dc','normalize']
  :['chain','plugin','filter','dehum','spectral','normalize','invert','fade'];
 return kinds.map((type,index)=>{
  const count=frames-index*34,window={start:1024+index*17,frames:count};
  const ranges=index%2?[{start:0,end:Math.floor(count*.45)},{start:Math.floor(count*.55),end:count}]:[{start:0,end:count}];
  const op={type,window,ranges,channel:-1,targetDb:-6};
  if(type==='plugin')op.plugin=structuredClone(recipe);
  if(type==='chain')op.chain={version:1,stages:structuredClone(stages)};
  if(type==='filter')op.parameters={highpass:120,lowpass:6000,gainDb:-2};
  if(type==='dehum')op.parameters={...restoration,frequency:50,harmonics:4,width:2};
  if(type==='spectral'){op.parameters={...restoration,low:1700,high:2400,reduction:12};op.channel=profile.channels-1;}
  return op;
 });
}
function source(id,buffer){return {id,name:id,buffer,sampleRate:buffer.sampleRate,channels:buffer.numberOfChannels,duration:buffer.duration,peaks:{min:new Float32Array([-.8]),max:new Float32Array([.8])}};}
function summary(values){
 const sorted=values.toSorted((a,b)=>a-b),at=p=>sorted[Math.min(sorted.length-1,Math.floor(sorted.length*p))]??0;
 return {samples:values.length,maxMs:Math.max(0,...values),p50Ms:at(.5),p95Ms:at(.95),gapsAbove50ms:values.filter(value=>value>50).length};
}
async function observe(run){
 const started=performance.now(),gaps=[];let last=started;
 const tick=()=>{const now=performance.now();gaps.push(now-last);last=now;};
 const timer=setInterval(tick,10);
 try{const result=await run();return {...result,elapsedMs:performance.now()-started};}
 finally{clearInterval(timer);tick();window.replayHeartbeat=summary(gaps);}
}
async function digest(planes){
 const result=[];
 for(const plane of planes){const hash=await crypto.subtle.digest('SHA-256',plane);result.push(Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join(''));}
 return result;
}

window.replayMeasurement={
 async setup(profile){
  return observe(async()=>{
   check(!fixture&&!prepared,'Prior measurement fixture still retained');
   const ops=operations(profile),first=ops[0].window,last=ops.at(-1).window;
   const originalBuffer=new AudioBuffer({numberOfChannels:profile.channels,length:first.start+first.frames+1024,sampleRate:profile.rate});
   for(let channel=0;channel<profile.channels;channel++){
    const pcm=originalBuffer.getChannelData(channel);
    for(let start=0;start<pcm.length;start+=65536){
     const end=Math.min(pcm.length,start+65536);
     for(let i=start;i<end;i++)pcm[i]=(.25*Math.sin(2*Math.PI*50*i/profile.rate)+.35*Math.sin(2*Math.PI*2110*i/profile.rate)+.2*Math.sin(2*Math.PI*911*i/profile.rate))*(channel?-.8:1);
     await new Promise(resolve=>setTimeout(resolve,0));
    }
   }
   // The existing derivative has its final saved window; replay always reads
   // the original. Its samples are deliberately distinct to detect misuse.
   const derivativeBuffer=new AudioBuffer({numberOfChannels:profile.channels,length:last.frames,sampleRate:profile.rate});
   for(let ch=0;ch<profile.channels;ch++)derivativeBuffer.getChannelData(ch).fill(.123);
   const original=source('measurement-original',originalBuffer),derivative=source('measurement-existing',derivativeBuffer);
   const clip={id:'measurement-clip',trackId:'measurement-track',sourceId:derivative.id,startTime:0,sourceOffset:0,duration:last.frames/profile.rate,gain:1,effects:[],fadeInDuration:0,fadeOutDuration:0,fadeInCurve:'linear',fadeOutCurve:'linear',name:'Replay measurement',sourceEdit:{sourceId:original.id,offset:last.start/profile.rate,journal:{version:1,sampleRate:profile.rate,channels:profile.channels},operations:ops}};
   const state={project:{id:'measurement',sampleRate:profile.rate,duration:profile.seconds,tracks:[{id:clip.trackId,name:'Measurement',volume:1,pan:0,muted:false,solo:false,effects:[],segments:[clip]}]},sources:new Map([[original.id,original],[derivative.id,derivative]]),isPlaying:false};
   const start=performance.now(),plan=sourcePluginRecallPlan(state,clip.id),admissionMs=performance.now()-start;
   check(plan.mixed&&plan.operations.length===8,'Wrong measurement history');
   fixture={state,plan,profile};
   return {admissionMs,operations:ops.map(op=>op.type),firstFrames:first.frames,outputFrames:last.frames,residentInputBytes:(originalBuffer.length+derivativeBuffer.length)*profile.channels*4};
  });
 },
 async inputDigest(){
  return digest([...Array.from({length:fixture.profile.channels},(_,ch)=>fixture.plan.original.buffer.getChannelData(ch)),...Array.from({length:fixture.profile.channels},(_,ch)=>fixture.plan.source.buffer.getChannelData(ch))]);
 },
 async replay(){
  return observe(async()=>{
   const {plan}=fixture;prepared=undefined;
   prepared=await renderSourcePluginRecall(plan,{...plan.recipe,parameters:{gain:1.125}},plan.operation,new AbortController().signal);
   check(prepared.pcm.length===fixture.profile.channels&&prepared.pcm.every(plane=>plane.length===plan.outputFrames),'Replay shape changed');
   return {frames:plan.outputFrames,channels:prepared.pcm.length,outputBytes:prepared.pcm.reduce((sum,plane)=>sum+plane.byteLength,0)};
  });
 },
 async outputDigest(){return digest(prepared.pcm);},
 async cancel(kind='timer'){
  return observe(async()=>{
   const {plan}=fixture,controller=new AbortController(),started=performance.now(),NativeWorker=window.Worker;
   let requested,settled,deadline,restorationStarts=0,restorationStops=0,workerScheduled=false;
   const abort=()=>{if(requested===undefined){requested=performance.now();controller.abort();}};
   let timer;
   if(kind==='timer'){deadline=started+20;timer=setTimeout(abort,20);}
   else{
    window.Worker=class extends NativeWorker{
     constructor(url,options){super(url,options);this.restoration=String(url).includes('sourceRestoration');}
     postMessage(...args){super.postMessage(...args);if(this.restoration){restorationStarts++;workerScheduled=true;deadline=performance.now();timer=setTimeout(abort,0);}}
     terminate(){if(this.restoration)restorationStops++;super.terminate();}
    };
   }
   let errorName;
   try{await renderSourcePluginRecall(plan,plan.recipe,plan.operation,controller.signal);}
   catch(error){errorName=error.name;}
   finally{settled=performance.now();clearTimeout(timer);window.Worker=NativeWorker;}
   // A small warmed fixture may finish before the timer fires. Record that
   // observation instead of turning machine speed into a flaky correctness gate.
   if(kind==='timer'&&requested===undefined&&!errorName)return {kind,completedBeforeRequest:true,totalMs:settled-started};
   check(errorName==='AbortError'&&requested!==undefined,'Cancelled replay completed or returned a different error');
   if(kind!=='timer')check(workerScheduled&&restorationStarts===1&&restorationStops===1,'Restoration cancellation did not stop its worker');
   check(fixture.state.sources.size===2,'Cancelled replay published a source');
   return {kind,errorName,requestDelayMs:requested-deadline,settleAfterRequestMs:settled-requested,totalMs:settled-started,restorationStarts,restorationStops};
  });
 },
 async release(){return observe(async()=>{fixture=undefined;prepared=undefined;await new Promise(resolve=>setTimeout(resolve,100));return {referencesReleased:true};});},
};
window.replayMeasurementReady=true;
