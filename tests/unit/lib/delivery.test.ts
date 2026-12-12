import {it,expect} from 'vitest';
import {DELIVERY_DEFAULTS,DeliveryQueue,deliveryDither,planDelivery} from '../../../src/lib/delivery';
import {cutInterchange} from '../../../src/lib/cutInterchange';
import type {TimelineProject,AudioSource} from '../../../src/types/audio';
const clip=(id:string,startTime=0)=>({id,trackId:'t',sourceId:'s',startTime,sourceOffset:2,duration:2,gain:1,effects:[]});
const project=()=>({id:'p',name:'Test',duration:5,sampleRate:48000,frameRate:25,masterEffects:[],tracks:[{id:'t',name:'Dialogue',volume:1,pan:0,muted:false,solo:false,segments:[clip('a'),clip('b',3)]}],editRange:{start:1,end:4},video:{path:'/camera.mp4',duration:5,clips:[],captions:{id:'captions',name:'Captions',visible:true,locked:false,rippleEnabled:true,burnIn:true,cues:[{id:'cue',start:.5,end:2,text:'Grüße'}]}}} as unknown as TimelineProject);
const sources=new Map([['s',{id:'s',filePath:'/Sound with space.wav',duration:10} as AudioSource]]);
it('freezes settings/project snapshots and clips shifted sidecars to the export range',()=>{const p=project(),settings={...DELIVERY_DEFAULTS,scope:'range' as const,captions:'srt' as const};const [plan]=planDelivery(p,sources,settings);p.name='changed';settings.bitDepth=16;expect(plan.project.name).toBe('Test');expect(plan.settings.bitDepth).toBe(24);expect(plan.sidecar?.text).toContain('00:00:00,000 --> 00:00:01,000');expect(plan.range).toEqual({start:1,end:4});});
it('selection isolates clips without moving source clocks or removing routing racks',()=>{const [plan]=planDelivery(project(),sources,{...DELIVERY_DEFAULTS,scope:'selection'},['b']);expect(plan.range).toEqual({start:3,end:5});expect(plan.project.tracks[0].segments.map(c=>c.id)).toEqual(['b']);expect(plan.project.tracks[0].segments[0].sourceOffset).toBe(2);});
it('stems select independent solo snapshots and unsupported combinations reject before rendering',()=>{const p=project();const plans=planDelivery(p,sources,{...DELIVERY_DEFAULTS,scope:'stems'},[],['t']);expect(plans[0].project.tracks[0].solo).toBe(true);expect(p.tracks[0].solo).toBe(false);expect(()=>planDelivery(p,sources,{...DELIVERY_DEFAULTS,format:'mp4',scope:'stems'},[],['t'])).toThrow(/unsupported/);expect(()=>planDelivery(p,sources,{...DELIVERY_DEFAULTS,format:'mp4',layout:'mono'})).toThrow(/unsupported/);expect(()=>planDelivery(p,sources,{...DELIVERY_DEFAULTS,format:'mp4',width:1921})).toThrow(/invalid/);});
it('queue serializes cancellation completion and retries with the retained snapshot',async()=>{const [plan]=planDelivery(project(),sources,DELIVERY_DEFAULTS);const starts:string[]=[];let release!:()=>void;const queue=new DeliveryQueue(async(job,signal)=>{starts.push(job.output);if(job.output==='one'){await new Promise<void>(resolve=>{release=resolve;});signal.throwIfAborted();}},()=>{});const one=queue.add(plan,'one'),two=queue.add(plan,'two');expect(starts).toEqual(['one']);queue.cancel(one.id);expect(starts).toEqual(['one']);release();await new Promise(r=>setTimeout(r,0));expect(one.status).toBe('cancelled');expect(two.status).toBe('done');const retried=queue.retry(one.id,'three');await new Promise(r=>setTimeout(r,0));expect(retried.plan).toBe(plan);expect(retried.status).toBe('done');queue.dispose();expect(()=>queue.add(plan,'four')).toThrow(/closed/);});
it('cut exchange preserves gaps/source offsets, URI escaping and overlapping timing',()=>{
 const p=project();
 p.tracks[0].segments.push(clip('overlap',1) as never);
 const exchange=cutInterchange(p,sources);
 const tracks=exchange.document.tracks.children;
 expect(tracks).toHaveLength(2);
 expect(tracks[0].children[0]).toMatchObject({
   OTIO_SCHEMA:'Clip.1',
   media_reference:{target_url:'file:///Sound%20with%20space.wav'},
   source_range:{start_time:{value:96000,rate:48000}},
 });
 expect(tracks[0].children[1]).toMatchObject({OTIO_SCHEMA:'Gap.1',source_range:{duration:{value:48000,rate:48000}}});
 expect(exchange.warnings.some(w=>w.includes('overlapping'))).toBe(true);
});
it('exports named sections with explicit clocks and rejects unknown naming tokens',async()=>{const {deliveryName}=await import('../../../src/lib/delivery');const p=project();p.sections=[{id:'intro',name:'Intro',start:0,end:1},{id:'answer',name:'Answer',start:3,end:5}];const plans=planDelivery(p,sources,{...DELIVERY_DEFAULTS,scope:'regions',nameTemplate:'{index} - {region}'});expect(plans.map(p=>p.name)).toEqual(['1 - Intro','2 - Answer']);expect(plans.map(p=>p.range)).toEqual([{start:0,end:1},{start:3,end:5}]);expect(()=>deliveryName('{unknown}',{project:'P',region:'',track:'',index:1})).toThrow(/invalid/);});
it('summing stems preserve upstream routing and ducking while isolating master contributions',()=>{const p=project();p.tracks[0].sends=[{id:'wet',target:'bus',gain:.5,preFader:false}];p.tracks.push({...p.tracks[0],id:'bus',name:'Return',kind:'bus',segments:[],sends:undefined});p.masterVolume=.3;p.outputLimiter={enabled:true,ceiling:-1,release:100} as never;p.masterEffects=[{type:'compressor',enabled:true,params:{}}];const plans=planDelivery(p,sources,{...DELIVERY_DEFAULTS,scope:'stems',stemMode:'summing'},[],['t','bus']);for(const plan of plans){expect(plan.project.masterVolume).toBe(1);expect(plan.project.masterEffects).toEqual([]);expect(plan.project.outputLimiter).toBeUndefined();expect(plan.project.tracks[0].sends?.[0].target).toBe('bus');expect(plan.project.tracks[0].sends?.[0].gain).toBe(.5);}expect(plans[0].project.tracks[0].output).toBeUndefined();expect(plans[1].project.tracks[0].output).not.toBe('master');expect(p.masterVolume).toBe(.3);});
it('restores interrupted jobs for deliberate retry without running them or changing outputs',()=>{const [plan]=planDelivery(project(),sources,DELIVERY_DEFAULTS),queue=new DeliveryQueue(async()=>{throw new Error('must not run');},()=>{});queue.restore([{id:'saved',plan,output:'original.wav',status:'running',phase:'encoding'}]);expect(queue.jobs[0].status).toBe('failed');expect(queue.jobs[0].error).toBe('delivery.interrupted');expect(queue.jobs[0].output).toBe('original.wav');queue.dispose();});
it('history cleanup preserves active and failed jobs and cannot alter completed snapshots',async()=>{const [plan]=planDelivery(project(),sources,DELIVERY_DEFAULTS);let release!:()=>void;const queue=new DeliveryQueue(async()=>{await new Promise<void>(r=>{release=r;});},()=>{});queue.restore([{id:'failed',plan,output:'missing.wav',status:'failed',phase:'failed'},{id:'done',plan,output:'finished.wav',status:'done',phase:'done'},{id:'cancelled',plan,output:'cancelled.wav',status:'cancelled',phase:'queued'}]);const active=queue.add(plan,'active.wav');expect(()=>queue.remove(active.id)).toThrow(/active/);expect(()=>queue.replacePlan('done',plan)).toThrow(/change/);queue.clearFinished();expect(queue.jobs.map(j=>j.id)).toEqual(['failed',active.id]);const changed={...plan,name:'Relinked'};queue.replacePlan('failed',changed);expect(queue.jobs[0].plan).toBe(changed);queue.remove('failed');expect(queue.jobs.map(j=>j.id)).toEqual([active.id]);release();await new Promise(r=>setTimeout(r,0));queue.dispose();});
it('dithers only 16-bit WAV deliveries, defaulting older settings to on and rejecting invalid values',()=>{const wav16={...DELIVERY_DEFAULTS,bitDepth:16 as const};expect(deliveryDither(wav16)).toBe(true);const legacy:typeof wav16={...wav16};delete legacy.dither;expect(deliveryDither(legacy)).toBe(true);expect(deliveryDither({...wav16,dither:false})).toBe(false);expect(deliveryDither(DELIVERY_DEFAULTS)).toBe(false);expect(deliveryDither({...wav16,format:'flac'})).toBe(false);expect(()=>planDelivery(project(),sources,{...wav16,dither:'yes' as unknown as boolean})).toThrow(/invalid/);});

it.each(['srt', 'vtt'] as const)('keeps %s cue times on the project clock even with another movie rate', captions => {
  const p = project(), fps = p.frameRate = 24000 / 1001;
  p.video!.captions!.cues = [
    {id: 'dragged', start: 36 / fps, end: 37 / fps, text: 'Later'},
    {id: 'first', start: 12 / fps, end: 13 / fps, text: 'First'},
  ];
  const [plan] = planDelivery(p, sources, {...DELIVERY_DEFAULTS, format: 'mp4', frameRate: 25, captions});
  expect(plan.sidecar?.text.replaceAll(',', '.')).toContain(
    '1\n00:00:00.501 --> 00:00:00.542\nFirst\n\n2\n00:00:01.502 --> 00:00:01.543\nLater\n');
  expect(p.video!.captions!.cues[0].id).toBe('dragged');
});

it.each(['srt', 'vtt'] as const)('rounds %s after clipping a free-time range and normalizes each text line', captions => {
  const p = project();
  p.editRange = {start: 1.0048, end: 2.0642};
  p.video!.captions!.cues = [
    {id: 'first', start: .1, end: 1.2452, text: '  First\r\nline  '},
    {id: 'next', start: 1.7777, end: 2.2, text: 'Next'},
  ];
  const [plan] = planDelivery(p, sources, {...DELIVERY_DEFAULTS, scope: 'range', captions});
  expect(plan.sidecar?.text.replaceAll(',', '.')).toContain(
    '1\n00:00:00.000 --> 00:00:00.240\n  First\nline  \n\n2\n00:00:00.773 --> 00:00:01.059\nNext\n');
});

it.each(['srt', 'vtt'] as const)('rejects lossy %s cue boundaries before queueing delivery', captions => {
  const p = project(), cue = p.video!.captions!.cues[0];
  const plan = () => planDelivery(p, sources, {...DELIVERY_DEFAULTS, captions});
  for (const text of ['First\n\nLast', 'First\r \rLast', 'A\u0000B', 'A\ud800']) {
    cue.text = text;
    expect(plan).toThrow('otio.captionSidecarInvalid');
  }
  cue.text = 'Too short';
  cue.end = cue.start + .0001;
  expect(plan).toThrow('otio.captionSidecarInvalid');
  cue.end = 2;
  cue.text = '<i>literal</i>';
  if (captions === 'srt') expect(plan).toThrow('otio.captionSrtMarkup');
  else expect(plan()[0].sidecar?.text).toContain('&lt;i&gt;literal&lt;/i&gt;');
});
