import {afterEach,expect,it,vi} from 'vitest';
import {maskOwnedSourceReplayPcm,validateSourceReplayPcm} from '../../../src/lib/sourceReplayPcm';

const signal=()=>new AbortController().signal;
afterEach(()=>vi.restoreAllMocks());

it('keeps disjoint wet ranges and dry channels exact across chunk boundaries',async()=>{
 const frames=140000,dry=[Float32Array.from({length:frames},(_,i)=>i/frames),new Float32Array(frames).fill(-.25)],wet=[new Float32Array(frames).fill(.75),new Float32Array(frames).fill(.5)],before=dry.map(c=>c.slice());
 const ranges=[{start:12,end:65540},{start:131070,end:139990}],result=await maskOwnedSourceReplayPcm(dry,wet,{channel:1,ranges},signal());
 expect(result).toBe(wet);expect(result[0]).toBe(wet[0]);expect(result[1]).toBe(wet[1]);
 expect(result[0]).toEqual(dry[0]);expect(result[0]).not.toBe(dry[0]);expect(result[1]).not.toBe(dry[1]);
 for(let i=0;i<frames;i++)if(result[1][i]!==((i>=12&&i<65540)||(i>=131070&&i<139990)?.5:-.25))throw new Error(`Wrong masked sample ${i}`);
 expect(dry).toEqual(before);expect(wet[1][0]).toBe(-.25);
});

it.each(['shape','nan','infinity'])('rejects %s wet PCM even in an unselected channel outside the selected interval',async kind=>{
 const dry=[new Float32Array(140000),new Float32Array(140000)],wet=dry.map(c=>c.slice());
 if(kind==='shape')wet[0]=new Float32Array(1);else wet[0][139999]=kind==='nan'?NaN:Infinity;
 await expect(maskOwnedSourceReplayPcm(dry,wet,{channel:1,ranges:[{start:10,end:20}]},signal())).rejects.toThrow('sourceRecall.format');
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
 await expect(maskOwnedSourceReplayPcm([new Float32Array(1)],[new Float32Array(1)],{channel:-1,ranges:[{start:0,end:1}]},controller.signal)).rejects.toMatchObject({name:'AbortError'});
});

it('keeps fully selected owned planes without copying or changing their samples',async()=>{
 const dry=[new Float32Array([1,2,3,4]),new Float32Array([4,3,2,1])],wet=dry.map(c=>Float32Array.from(c,v=>v*.25)),before=wet.map(c=>c.slice());
 const result=await maskOwnedSourceReplayPcm(dry,wet,{channel:-1,ranges:[{start:0,end:4}]},signal());
 expect(result).toBe(wet);expect(result).toEqual(before);expect(dry[0][0]).toBe(1);
});

it('canonicalizes overlapping and unordered masks before restoring their dry gaps',async()=>{
 const dry=[new Float32Array(12).fill(-1)],wet=[new Float32Array(12).fill(.5)];
 const result=await maskOwnedSourceReplayPcm(dry,wet,{channel:0,ranges:[{start:7,end:10},{start:3,end:6},{start:1,end:4}]},signal());
 expect([...result[0]]).toEqual([-1,.5,.5,.5,.5,.5,-1,.5,.5,.5,-1,-1]);expect(dry[0]).toEqual(new Float32Array(12).fill(-1));
});

it.each(['dry plane','other dry channel','shared wet planes','oversized wet view','offset wet view'])('rejects %s ownership before writing any retained input',async kind=>{
 const dry=[new Float32Array([1,2,3,4]),new Float32Array([4,3,2,1])],before=dry.map(c=>c.slice()),wet=dry.map(c=>Float32Array.from(c,v=>v*.25));
 if(kind==='dry plane')wet[0]=dry[0];
 if(kind==='other dry channel')wet[0]=dry[1];
 if(kind==='shared wet planes')wet[1]=wet[0];
 if(kind==='oversized wet view')wet[0]=new Float32Array(8).subarray(0,4);
 if(kind==='offset wet view')wet[0]=new Float32Array(8).subarray(4);
 const wetBefore=wet.map(c=>c.slice());
 await expect(maskOwnedSourceReplayPcm(dry,wet,{channel:1,ranges:[{start:1,end:3}]},signal())).rejects.toThrow('sourceRecall.format');
 expect(dry).toEqual(before);expect(wet).toEqual(wetBefore);
});

it('discards a partially masked owned result on cancellation while preserving dry sources',async()=>{
 const frames=140000,dry=[new Float32Array(frames).fill(-.25)],wet=[new Float32Array(frames).fill(.5)],controller=new AbortController();let now=0;
 vi.spyOn(performance,'now').mockImplementation(()=>now+=9);
 const set=wet[0].set.bind(wet[0]);
 vi.spyOn(wet[0],'set').mockImplementation((source,offset)=>{set(source,offset);setTimeout(()=>controller.abort(),0);});
 await expect(maskOwnedSourceReplayPcm(dry,wet,{channel:0,ranges:[{start:139990,end:frames}]},controller.signal)).rejects.toMatchObject({name:'AbortError'});
 expect(dry[0]).toEqual(new Float32Array(frames).fill(-.25));expect(dry[0].byteLength).toBe(frames*4);
 expect(wet[0][0]).toBe(-.25);expect(wet[0][139999]).toBe(.5);
});
