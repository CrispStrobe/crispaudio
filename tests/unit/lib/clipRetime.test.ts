import {it,expect,vi} from 'vitest';
import {planRetime,applyRetime,originalWindow,validRetime} from '../../../src/lib/clipRetime';
import {deserializeProject,serializeProject} from '../../../src/lib/projectFile';
import type {TimelineProject,AudioSource} from '../../../src/types/audio';
const settings={rate:2,reverse:false,preservePitch:true,semitones:0};
const sources=new Map([['sound',{id:'sound',duration:10} as AudioSource]]);
const fixture=()=>({id:'p',name:'p',duration:4,sampleRate:48000,frameRate:25,masterEffects:[],tracks:[{id:'t',name:'t',volume:1,pan:0,muted:false,solo:false,segments:[{id:'a',trackId:'t',sourceId:'sound',sourceOffset:2,startTime:0,duration:4,linkGroup:'av',name:'s',gain:1,effects:[],fadeInDuration:.2,fadeOutDuration:.4,fadeInCurve:'linear',fadeOutCurve:'linear',color:'#fff'}]}],video:{path:'original.mp4',duration:10,session:{},clips:[{id:'v',startTime:0,duration:4,sourceOffset:2,linkGroup:'av',fadeIn:.2,fadeOut:.4,transition:'cut',transitionDuration:0,composition:{x:0,y:0,scale:1,rotation:0,opacity:1,crop:{left:0,right:0,top:0,bottom:0},keyframeOffset:1,keyframes:[{time:2,x:1,y:0,scale:1,rotation:0,opacity:1}]}}]}} as TimelineProject);
it('retimes linked AV atomically and scales fades/keyframe clocks while retaining originals',()=>{
 const p=fixture(),before=JSON.stringify(p),plans=planRetime(p,['v'],settings,sources);expect(plans).toHaveLength(2);
 const next=applyRetime(p,plans,new Map([['a',{id:'derived-a',duration:2}],['v',{id:'derived-v',path:'derived.mp4',duration:2}]]));
 expect(next.duration).toBe(2);expect(next.tracks[0].segments[0].fadeOutDuration).toBe(.2);expect(next.video!.clips![0].composition!.keyframeOffset).toBe(.5);expect(next.video!.clips![0].composition!.keyframes![0].time).toBe(1);expect(next.video!.path).toBe('original.mp4');expect(JSON.stringify(p)).toBe(before);
 expect(validRetime(next,new Set(['sound','derived-a']))).toBe(true);
 const restored=applyRetime(next,planRetime(next,['a'],settings,sources),new Map(),true);expect(restored.duration).toBe(4);expect(restored.tracks[0].segments[0].sourceId).toBe('sound');expect(restored.video!.clips![0].sourceId).toBeUndefined();expect(restored.video!.clips![0].sourceOffset).toBe(2);
});
it('reapplying settings after reverse trim maps the retained original interval',()=>{
 const p=fixture(),plans=planRetime(p,['a'],{...settings,reverse:true},sources),next=applyRetime(p,plans,new Map([['a',{id:'da',duration:2}],['v',{id:'dv',path:'d.mp4',duration:2}]]));
 const clip={...next.tracks[0].segments[0],sourceOffset:.25,duration:1};expect(originalWindow(clip)).toEqual({sourceId:'sound',offset:3.5,duration:2});
});
it.each([
  {label: 'primary', sourceId: undefined},
  {label: 'second', sourceId: 'camera-b'},
])('uses the relinked $label camera when saving and retiming again', async ({sourceId}) => {
  const p = fixture();
  p.tracks = [];
  const video = p.video!, clip = video.clips![0];
  delete clip.linkGroup;
  if (sourceId) {
    clip.sourceId = sourceId;
    video.sources = [{id: sourceId, name: 'B', path: '/old/b.mov', duration: 10}];
  }
  const old = sourceId ? '/old/b.mov' : video.path;
  const plans = planRetime(p, ['v'], settings, new Map());
  const derived = applyRetime(p, plans, new Map([['v', {id: 'render', path: '/render.mp4', duration: 2}]]));
  const json = serializeProject(derived, new Map());
  const locate = vi.fn(async () => '/moved/new.mov');
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke: async (command: string, {path}: {path: string}) => {
    if (command === 'relocate_resource_paths') return {};
    if (command === 'prepare_video_preview' && path === old) throw new Error('missing');
    return path;
  }});
  try {
    const {project} = await deserializeProject(json, {} as AudioContext, locate);
    expect(locate).toHaveBeenCalledExactlyOnceWith(old);
    expect(serializeProject(project, new Map())).not.toContain(old);
    const picture = project.video!.clips![0];
    expect(picture.retime!.original.path).toBe('/moved/new.mov');
    // The cached path can also be stale after an in-session relink.
    picture.retime!.original.path = '/stale.mov';
    picture.sourceOffset = .5;
    picture.duration = 1;
    const [plan] = planRetime(project, ['v'], settings, new Map());
    expect(plan.original).toEqual({sourceId, path: '/moved/new.mov', offset: 3, duration: 2});
    expect(picture.retime!.original.path).toBe('/stale.mov');
    const restored = applyRetime(project, [plan], new Map(), true);
    expect(restored.video!.clips![0]).toMatchObject({sourceId, sourceOffset: 3, duration: 2});
  } finally {
    vi.unstubAllGlobals();
  }
});
it('rejects locks, missing originals, invalid rates and picture overlaps without mutation',()=>{
 const p=fixture();p.tracks[0].locked=true;expect(()=>planRetime(p,['v'],settings,sources)).toThrow(/locked/);p.tracks[0].locked=false;expect(()=>planRetime(p,['v'],{...settings,rate:0},sources)).toThrow(/invalid/);
 expect(()=>planRetime(p,['a'],settings,new Map())).toThrow(/bounds/);
});
it('cache sample rounding stays within source bounds and restores the exact original interval',()=>{
 const p=fixture(),plans=planRetime(p,['a'],settings,sources),rounded=2-1/48000,next=applyRetime(p,plans,new Map([['a',{id:'da',duration:rounded}],['v',{id:'dv',path:'d.mp4',duration:2}]]));expect(next.tracks[0].segments[0].duration).toBe(rounded);expect(originalWindow(next.tracks[0].segments[0]).duration).toBeCloseTo(4,12);const restored=applyRetime(next,planRetime(next,['a'],settings,sources),new Map(),true);expect(restored.tracks[0].segments[0].duration).toBeCloseTo(4,12);
});

it('restores a whole camera frame after trimming a hold and rejects invalid saved freezes', async () => {
  const fps = 30000/1001;
  const project = fixture();
  project.frameRate = fps;
  project.tracks = [];
  const video = project.video!;
  video.sources = [{id: 'copy', name: 'Hold', path: 'hold.mp4', frameRate: fps, duration: 8/fps}];
  const held = video.clips![0];
  delete held.linkGroup;
  delete held.composition;
  const original = {path: video.path, offset: 120/fps, duration: 1/fps};
  const freeze = {rate: 0, reverse: false, preservePitch: false, semitones: 0, original, renderDuration: 8/fps};
  Object.assign(held, {sourceId: 'copy', sourceOffset: 3/fps, duration: 2/fps, fadeIn: 0, fadeOut: 0,
    sourceClock: {sourceId: 'legacy-video', sourceRate: fps}, retime: freeze});
  // A project clock change cannot redefine the original camera frame.
  project.frameRate = 25;
  const loaded = await deserializeProject(serializeProject(project, new Map()), {} as AudioContext);
  const plans = planRetime(loaded.project, ['v'], {...settings, rate: 1}, loaded.sources);
  expect(plans[0].original).toEqual(original);
  const restored = applyRetime(loaded.project, plans, new Map(), true);
  expect(restored.video!.clips![0]).toMatchObject({
    sourceId: undefined, sourceOffset: 120/fps, duration: 1/fps, retime: undefined,
  });

  for (const change of [
    {original: {...original, duration: 2/fps}}, {original: {...original, offset: 4.5/fps}},
    {renderDuration: undefined}, {renderDuration: 7/fps}, {reverse: true}, {preservePitch: true}, {semitones: 1},
  ]) {
    held.retime = {...freeze, ...change};
    expect(validRetime(project, new Set())).toBe(false);
  }
  const audio = fixture();
  audio.tracks[0].segments[0].retime = {...freeze, original: {...original, sourceId: 'sound'}};
  expect(validRetime(audio, new Set(['sound']))).toBe(false);
});
