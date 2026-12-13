import type {SourceEditOperation} from '../../src/types/audio';
import {DEFAULT_RESTORATION} from '../../src/lib/sourceRestoration';
import {recallFixture} from './sourcePluginRecall';

export type ReplayProcessorKind='chain'|'filter'|'dehum'|'spectral'|'declip';
export function replayProcessorOperation(type:ReplayProcessorKind):SourceEditOperation{
 const op:SourceEditOperation={type,channel:-1,ranges:[{start:0,end:4800}],targetDb:-1};
 if(type==='chain')op.chain={version:1,stages:[{id:'hp',kind:'highpass',enabled:true,value:80},{id:'clip',kind:'clipper',enabled:true,value:-6},{id:'gain',kind:'gain',enabled:false,value:-3}]};
 else if(type==='filter')op.parameters={highpass:80,lowpass:16000,gainDb:-3};
 else{const {kind:ignored,...parameters}=DEFAULT_RESTORATION;void ignored;op.parameters=parameters;}
 return op;
}
export function replayProcessorFixture(type:ReplayProcessorKind,rate=48000,channels=2,before=true){
 const f=recallFixture(rate,channels),plugin=structuredClone(f.clip.sourceEdit!.operations[0]),processor=replayProcessorOperation(type),operations=before?[processor,plugin]:[plugin,processor];
 operations[0].window={start:1200,frames:6000};operations[0].ranges=[{start:0,end:2800},{start:3200,end:6000}];
 operations[1].window={start:2400,frames:4800};operations[1].ranges=[{start:100,end:2300},{start:2500,end:4700}];
 f.clip.sourceEdit={sourceId:'original',offset:2400/rate,journal:{version:1,sampleRate:rate,channels},operations};
 return {...f,plugin,processor,operations};
}
