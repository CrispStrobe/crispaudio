import {validShapeReview} from './automationShapeMetadata';
import type { GainPoint, TimelineTrack, AudioSource } from '../types/audio';
/** A point controls the segment to its right. Missing curve is Linear. */
export const validAutomationCurve=(point:GainPoint)=>(point.curve===undefined||point.curve==='linear'||point.curve==='step')&&validShapeReview(point);
export function curveFields(points:GainPoint[]|undefined,time:number):Pick<GainPoint,'curve'|'shapeReview'> {
 let point:GainPoint|undefined;for(const p of points??[])if(p.time<=time&&(!point||p.time>=point.time))point=p;
 return {...(point?.curve==='step'?{curve:'step' as const}:{}),...(point?.time===time&&point.shapeReview?{shapeReview:point.shapeReview}:{})};
}
export function automationCheckTimes(a:GainPoint[],b:GainPoint[]):number[]{
 const times=[...new Set([...a,...b].map(p=>p.time))].sort((a,b)=>a-b);
 return [...times,...times.slice(1).map((time,i)=>times[i]+(time-times[i])/2)];
}
/** Schedule normalized points, including an exact jump at a Step segment end. */
export function schedulePoints(param:AudioParam,sorted:GainPoint[],contextStart:number,timelineStart:number,transform=(v:number)=>v){
 for(let i=0;i<sorted.length;i++){const point=sorted[i];if(point.time<=timelineStart)continue;
  const clock=contextStart+point.time-timelineStart;
  if(i>0&&sorted[i-1].curve==='step')param.setValueAtTime(transform(point.value),clock);
  else param.linearRampToValueAtTime(transform(point.value),clock);
 }
}
/** Stable, last-supplied point wins at an identical clock; endpoints hold. */
export function normalizeGainPoints(points:GainPoint[]|undefined):GainPoint[] {
  return [...new Map((points??[]).filter(p=>Number.isFinite(p.time)&&Number.isFinite(p.value)&&p.time>=0&&p.value>=0&&validAutomationCurve(p)).map(p=>[p.time,p])).values()].sort((a,b)=>a.time-b.time);
}
/** Moving onto a point replaces it; no implicit endpoints or new curve types. */
export function editGainPoint(points:GainPoint[]|undefined,originalTime:number|null,point:GainPoint):GainPoint[] {
  return normalizeGainPoints([...(points??[]).filter(p=>p.time!==originalTime&&p.time!==point.time),point]);
}
export function gainAt(points:GainPoint[]|undefined,time:number):number {
  const sorted=normalizeGainPoints(points);
  if(!sorted.length)return 1;
  if(time<=sorted[0].time)return sorted[0].value;
  for(let i=1;i<sorted.length;i++)if(time<sorted[i].time){const a=sorted[i-1],b=sorted[i];return a.curve==='step'?a.value:a.value+(b.value-a.value)*(time-a.time)/(b.time-a.time);}
  return sorted.at(-1)!.value;
}
export function scheduleGain(param:AudioParam,points:GainPoint[]|undefined,contextStart:number,timelineStart:number){
  param.setValueAtTime(gainAt(points,timelineStart),contextStart);
  schedulePoints(param,normalizeGainPoints(points),contextStart,timelineStart);
}
/** Absolute pan, with the static position as the empty-lane fallback. */
export function normalizePanPoints(points:GainPoint[]|undefined):GainPoint[] {
  return [...new Map((points??[]).filter(p=>Number.isFinite(p.time)&&p.time>=0&&Number.isFinite(p.value)&&p.value>=-1&&p.value<=1&&validAutomationCurve(p)).map(p=>[p.time,p])).values()].sort((a,b)=>a.time-b.time);
}
export function editPanPoint(points:GainPoint[]|undefined,originalTime:number|null,point:GainPoint):GainPoint[] {
  return normalizePanPoints([...(points??[]).filter(p=>p.time!==originalTime&&p.time!==point.time),point]);
}
export function panAt(points:GainPoint[]|undefined,time:number,fallback=0):number {
  const sorted=normalizePanPoints(points);
  if(!sorted.length)return Math.max(-1,Math.min(1,fallback));
  if(time<=sorted[0].time)return sorted[0].value;
  for(let i=1;i<sorted.length;i++)if(time<sorted[i].time){const a=sorted[i-1],b=sorted[i];return a.curve==='step'?a.value:a.value+(b.value-a.value)*(time-a.time)/(b.time-a.time);}
  return sorted.at(-1)!.value;
}
export function schedulePan(param:AudioParam,points:GainPoint[]|undefined,contextStart:number,timelineStart:number,fallback=0){
  param.setValueAtTime(panAt(points,timelineStart,fallback),contextStart);
  schedulePoints(param,normalizePanPoints(points),contextStart,timelineStart);
}
export interface MicSection { start:number; end:number; trackId:string; confidence:number }
/** Measured suggestions, not speaker recognition. Normalize each mic's active level first. */
export async function suggestMicSections(tracks:TimelineTrack[],sources:Map<string,AudioSource>,signal:AbortSignal=new AbortController().signal):Promise<MicSection[]>{
  const duration=Math.max(0,...tracks.flatMap(t=>t.segments).map(c=>c.startTime+c.duration));
  if(duration>7200)throw new Error('Microphone comparison is limited to two hours');
  const levels:number[][]=[];
  for(const track of tracks){
    const bins=new Array(Math.ceil(duration)).fill(0);
    for(const clip of track.segments){
      const source=sources.get(clip.sourceId);if(!source)throw new Error('Missing microphone audio');
      const rate=source.sampleRate, resident=source.buffer?.getChannelData(0);
      const frames=source.regions?.wav.frames ?? resident!.length;
      for(let second=Math.floor(clip.startTime);second<Math.min(bins.length,clip.startTime+clip.duration);second++){
        signal.throwIfAborted();
        const a=Math.max(0,Math.ceil((clip.sourceOffset+Math.max(second,clip.startTime)-clip.startTime)*rate));
        const b=Math.min(frames,Math.floor((clip.sourceOffset+Math.min(second+1,clip.startTime+clip.duration)-clip.startTime)*rate));
        if(b<=a)continue;
        // Restrict linked reads to this microphone's current second, keeping
        // the same analysis grid across trims and partial bins.
        const data=resident ? resident.subarray(a,b) : (await source.regions!.buffer(a,b-a,signal)).getChannelData(0);
        let sum=0,count=0;for(let i=0;i<data.length;i+=Math.max(1,Math.floor(rate/8000))){sum+=data[i]*data[i];count++;}
        bins[second]+=count?Math.sqrt(sum/count):0;
        if(second%60===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
      }
    }
    const active=[...bins].filter(v=>v>1e-5).sort((a,b)=>b-a);
    const reference=active[Math.floor(active.length*.3)]||1;
    levels.push(bins.map(v=>v/reference));
  }
  const sections:MicSection[]=[];let chosen=0,pending=-1,held=0;
  for(let second=0;second<Math.ceil(duration);second++){
    const values=levels.map((bins,i)=>({i,v:bins[second]||0})).sort((a,b)=>b.v-a.v),best=values[0];
    const ratio=best.v/Math.max(.001,values[1]?.v??.001);
    if(best.v>.05&&ratio>1.4&&best.i!==chosen){if(pending===best.i)held++;else{pending=best.i;held=1;}if(held>=2){chosen=best.i;held=0;}}
    else{pending=-1;held=0;}
    const last=sections.at(-1),end=Math.min(duration,second+1),confidence=Math.min(1,Math.max(0,(ratio-1)/2));
    if(last?.trackId===tracks[chosen].id){last.end=end;last.confidence=Math.min(last.confidence,confidence);}else sections.push({start:second,end,trackId:tracks[chosen].id,confidence});
  }
  return sections;
}
export function micAutomation(trackId:string,sections:MicSection[],crossfade=.08):GainPoint[]{
  const points:GainPoint[]=[];
  sections.forEach((section,i)=>{
    const value=section.trackId===trackId?1:0;
    if(!i)points.push({time:0,value});
    else{const prior=sections[i-1].trackId===trackId?1:0;const half=Math.min(crossfade/2,(section.end-section.start)/2,(sections[i-1].end-sections[i-1].start)/2);points.push({time:section.start-half,value:prior},{time:section.start+half,value});}
  });
  return points;
}
