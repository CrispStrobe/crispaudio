import {describe,expect,it} from 'vitest';
import {presetTemplate,renderTitleClip,renderTitleClips,titleTemplate,TITLE_TEMPLATES} from '../../../src/lib/titleTemplates';

describe('title templates',()=>{
  it('exposes the built-in lower thirds',()=>{
    expect(TITLE_TEMPLATES.map(t=>t.id)).toContain('diagonal');
    expect(titleTemplate('diagonal')?.style.slant).toBe(0.12);
  });
  it('resolves a diagonal lower third with name/role and motion',()=>{
    const clip=renderTitleClip('diagonal',{name:'Tim Florian Siegmund',role:'Referent'},10,6,'left-right','title');
    expect(clip.id).toBe('title');
    expect(clip.text).toBe('Tim Florian Siegmund\nReferent');
    expect(clip.style?.slant).toBe(0.12);
    expect(clip.composition.keyframes?.length).toBe(4);
    expect(clip.composition.keyframes![0].x).toBeLessThan(clip.composition.keyframes![1].x);
    expect(clip.composition.keyframes![3].x).toBeGreaterThan(clip.composition.keyframes![2].x);
  });
  it('supports right-to-left and fade',()=>{
    const reverse=renderTitleClip('diagonal',{name:'A',role:'B'},0,6,'right-left','r');
    expect(reverse.composition.keyframes![0].x).toBeGreaterThan(reverse.composition.keyframes![1].x);
    const fade=renderTitleClip('lower-third',{name:'A',role:'B'},0,5,'fade','f');
    expect(fade.composition.keyframes![0].opacity).toBe(0);
    expect(fade.composition.keyframes![1].opacity).toBe(1);
  });
  it('resolves a packaged image band plus text',()=>{
    const template={...TITLE_TEMPLATES[0],kind:'image' as const,image:'/tmp/band.png'};
    const clips=renderTitleClips(template,{name:'A',role:'B'},2,6,'left-right','id');
    expect(clips.map(c=>c.type)).toEqual(['image','title']);
    expect(clips[0].path).toBe('/tmp/band.png');
    expect(clips[1].style?.backgroundOpacity).toBe(template.style.backgroundOpacity);
  });
  it('reuses a saved user preset and scales its animation',()=>{
    const preset={id:'p1',name:'My brand',text:'Saved name\nSaved role',duration:4,style:TITLE_TEMPLATES[0].style,composition:{...renderTitleClip('lower-third',{name:'A',role:'B'},0,4,'left-right','x').composition}};
    const template=presetTemplate(preset);
    const clip=renderTitleClips(template,{name:'',role:''},2,8,'none','preset')[0];
    expect(clip.text).toBe('Saved name\nSaved role');
    expect(clip.composition.keyframes?.at(-1)?.time).toBe(8);
  });
  it('rejects unknown templates and starts',()=>{
    expect(()=>renderTitleClip('nope',{name:'A',role:'B'},0,5,'none','x')).toThrow();
    expect(()=>renderTitleClip('lower-third',{name:'A',role:'B'},-1,5,'none','x')).toThrow();
  });
});
