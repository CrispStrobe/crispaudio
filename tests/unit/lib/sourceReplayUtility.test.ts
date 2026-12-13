import {expect,it} from 'vitest';
import {processOwnedSourceReplayUtility,processSourceReplayUtility,type SourceReplayUtilityOperation,type SourceReplayUtilityRequest} from '../../../src/lib/sourceReplayUtility';

const bytes=(plane:Float32Array)=>new Uint8Array(plane.buffer,plane.byteOffset,plane.byteLength);
function fixture(operation:SourceReplayUtilityOperation='swap'):SourceReplayUtilityRequest{
 return {channels:[new Float32Array([1,2,3,4,5,6,7,8]),new Float32Array([8,7,6,5,4,3,2,1])],ranges:[{start:1,end:3},{start:5,end:7}],operation,channel:-1,targetDb:-6,rate:48000};
}

it.each(['normalize','silence','dc','fade','invert','swap','mono','leftToRight','rightToLeft'] as const)('reuses worker planes for %s with byte-identical ordinary math',operation=>{
 const stereoOnly=['swap','mono','leftToRight','rightToLeft'].includes(operation);
 for(const rate of [44100,48000])for(const count of stereoOnly?[2]:[1,2])for(const channel of stereoOnly?[-1]:count===1?[-1,0]:[-1,0,1]){
  const channels=Array.from({length:count},(_,ch)=>Float32Array.from({length:1024},(_,i)=>i===0?-0:(((i*(ch+3))%31)-15)/32)),snapshots=channels.map(plane=>new Float32Array(plane));
  // Adjacent/overlapping ranges merge before local means or fades. Dry gaps and
  // unselected channels must retain their exact sample representation.
  const request:SourceReplayUtilityRequest={channels,ranges:[{start:253,end:1003},{start:3,end:9},{start:7,end:14}],operation,channel,targetDb:-6,rate};
  const expected=processSourceReplayUtility(request);
  channels.forEach((plane,ch)=>{expect(bytes(plane)).toEqual(bytes(snapshots[ch]));expect(expected[ch]).not.toBe(plane);});
  const actual=processOwnedSourceReplayUtility(request);
  actual.forEach((plane,ch)=>{expect(plane).toBe(channels[ch]);expect(plane.buffer).toBe(channels[ch].buffer);expect(bytes(plane)).toEqual(bytes(expected[ch]));});
 }
});

it.each([
 ['swap',[[1,7,6,4,5,3,2,8],[8,2,3,5,4,6,7,1]]],
 ['mono',[[1,4.5,4.5,4,5,4.5,4.5,8],[8,4.5,4.5,5,4,4.5,4.5,1]]],
] as const)('reads both original stereo samples before owned %s writes', (operation,expected)=>{
 const request=fixture(operation),output=processOwnedSourceReplayUtility(request);
 expect(output.map(plane=>[...plane])).toEqual(expected);
 const copied=output.map(plane=>new Float32Array(plane));
 if(operation==='swap')expect(processOwnedSourceReplayUtility({...request,channels:copied}).map(plane=>[...plane])).toEqual(fixture().channels.map(plane=>[...plane]));
});

it.each([
 ['shared plane',()=>{const plane=new Float32Array(8).fill(.25);return [plane,plane];}],
 ['shared backing',()=>{const plane=new Float32Array(8).fill(.25);return [plane,new Float32Array(plane.buffer)];}],
 ['offset view',()=>[new Float32Array(10).fill(.25).subarray(1,9),new Float32Array(8).fill(.5)]],
 ['oversized backing',()=>[new Float32Array(10).fill(.25).subarray(0,8),new Float32Array(8).fill(.5)]],
 ['shared memory',()=>[new Float32Array(new SharedArrayBuffer(32)),new Float32Array(8)]],
] as const)('refuses %s before mutating worker input',(_name,create)=>{
 const channels=create(),before=channels.map(plane=>new Float32Array(plane));
 expect(()=>processOwnedSourceReplayUtility({...fixture('invert'),channels})).toThrow('sourceRecall.format');
 channels.forEach((plane,ch)=>expect(bytes(plane)).toEqual(bytes(before[ch])));
});

it.each(['normalize','silence','dc','fade','invert','swap','mono','leftToRight','rightToLeft'] as const)('keeps finite-sample checks around owned %s',operation=>{
 const selected=fixture(operation);selected.channels[0][1]=NaN;
 expect(()=>processOwnedSourceReplayUtility(selected)).toThrow('sourceEditor.invalidPcm');
 const dry=fixture(operation);dry.channels[1][0]=Infinity;
 expect(()=>processOwnedSourceReplayUtility(dry)).toThrow('sourceRecall.format');
});

it('rejects invalid PCM in an unselected channel and arithmetic overflow',()=>{
 const unselected=fixture('silence');unselected.channel=0;unselected.channels[1][2]=NaN;
 expect(()=>processOwnedSourceReplayUtility(unselected)).toThrow('sourceRecall.format');
 const channels=[new Float32Array([3e38,-3e38,-3e38])];
 expect(()=>processOwnedSourceReplayUtility({...fixture('dc'),channels,ranges:[{start:0,end:3}]})).toThrow('sourceRecall.format');
});
