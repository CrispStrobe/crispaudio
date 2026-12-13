import {afterEach,expect,it,vi} from 'vitest';
import {maskSourceReplayPcm,validateSourceReplayPcm} from '../../../src/lib/sourceReplayPcm';

const signal=()=>new AbortController().signal;
afterEach(()=>vi.restoreAllMocks());

it('keeps disjoint wet ranges and dry channels exact across chunk boundaries',async()=>{
 const frames=140000,dry=[Float32Array.from({length:frames},(_,i)=>i/frames),new Float32Array(frames).fill(-.25)],wet=[new Float32Array(frames).fill(.75),new Float32Array(frames).fill(.5)],before=dry.map(c=>c.slice());
 const ranges=[{start:12,end:65540},{start:131070,end:139990}],result=await maskSourceReplayPcm(dry,wet,{channel:1,ranges},signal());
 expect(result[0]).toEqual(dry[0]);expect(result[0]).not.toBe(dry[0]);expect(result[1]).not.toBe(dry[1]);
 for(let i=0;i<frames;i++)if(result[1][i]!==((i>=12&&i<65540)||(i>=131070&&i<139990)?.5:-.25))throw new Error(`Wrong masked sample ${i}`);
 expect(dry).toEqual(before);expect(wet[1][0]).toBe(.5);
});

it.each(['shape','nan','infinity'])('rejects %s wet PCM even in an unselected channel outside the selected interval',async kind=>{
 const dry=[new Float32Array(140000),new Float32Array(140000)],wet=dry.map(c=>c.slice());
 if(kind==='shape')wet[0]=new Float32Array(1);else wet[0][139999]=kind==='nan'?NaN:Infinity;
 await expect(maskSourceReplayPcm(dry,wet,{channel:1,ranges:[{start:10,end:20}]},signal())).rejects.toThrow('sourceRecall.format');
 expect(dry[0][139999]).toBe(0);
});

it('handles cancellation while scanning a large window before a later corrupt sample is reached',async()=>{
 const pcm=[new Float32Array(200000)],controller=new AbortController();pcm[0][199999]=NaN;
 let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now+=9);
 const timer=setTimeout(()=>controller.abort(),0);
 try{await expect(validateSourceReplayPcm(pcm,1,200000,controller.signal)).rejects.toMatchObject({name:'AbortError'});}finally{clearTimeout(timer);}
 expect(pcm[0].length).toBe(200000);
});

it('does not allocate or prepare PCM for an already cancelled mask',async()=>{
 const controller=new AbortController();controller.abort();
 await expect(maskSourceReplayPcm([new Float32Array(1)],[new Float32Array(1)],{channel:-1,ranges:[{start:0,end:1}]},controller.signal)).rejects.toMatchObject({name:'AbortError'});
});
