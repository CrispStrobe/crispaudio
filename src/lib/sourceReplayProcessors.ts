import type {SourceEditOperation} from '../types/audio';
import {DEFAULT_SOURCE_FILTER,sourceFilterRenderPlan,type SourceFilterSettings} from '../audio/engine/SourceFilter';
import {validSourceChain} from './sourceChainRecipe';
import {validateRestoration,type RestorationSettings} from './sourceRestoration';

const FILTER_PARAMETERS=['highpass','lowpass','gainDb'] as const;
const RESTORATION_PARAMETERS=['frequency','harmonics','width','low','high','reduction','ceiling'] as const;
const RESTORATION_KINDS=new Set(['dehum','spectral','declip']);
function exactKeys(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const actual=Object.keys(value);return actual.length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
function parameters<K extends string>(value:unknown,keys:readonly K[]):Record<K,number>{
 if(!exactKeys(value,keys)||keys.some(key=>!Number.isFinite(value[key])))throw new Error('sourceRecall.format');
 return value as Record<K,number>;
}
export type SourceReplayProcessor=
 | {kind:'filter';settings:SourceFilterSettings}
 | {kind:'restoration';settings:RestorationSettings};

/** Current-format recipes only. Validate every saved window before any helper
 * starts; never fill missing processor settings or ignore future parameters. */
export function sourceReplayProcessor(op:SourceEditOperation,channels:Float32Array[],rate:number,budgetBytes:number):SourceReplayProcessor|undefined{
 if(op.type==='filter'||op.type==='chain'){
  if(op.plugin!==undefined)throw new Error('sourceRecall.unsupported');
  let settings:SourceFilterSettings;
  if(op.type==='filter'){
   if(op.chain!==undefined)throw new Error('sourceRecall.unsupported');
   settings={...parameters(op.parameters,FILTER_PARAMETERS)};
  }else{
   if(op.parameters!==undefined)throw new Error('sourceRecall.unsupported');
   const chain=op.chain;
   if(!validSourceChain(chain)||!exactKeys(chain,['version','stages'])||chain.stages.some(stage=>!exactKeys(stage,['id','kind','enabled','value'])))throw new Error('sourceRecall.format');
   // The legacy fields are inactive when a complete chain is present.
   settings={...DEFAULT_SOURCE_FILTER,chain};
  }
  sourceFilterRenderPlan(channels,op.ranges,op.channel,rate,settings,budgetBytes);
  return {kind:'filter',settings};
 }
 if(RESTORATION_KINDS.has(op.type)){
  if(op.plugin!==undefined||op.chain!==undefined)throw new Error('sourceRecall.unsupported');
  const saved=parameters(op.parameters,RESTORATION_PARAMETERS),settings={...saved,kind:op.type as RestorationSettings['kind']};
  validateRestoration(channels,op.ranges,rate,op.channel,settings);
  return {kind:'restoration',settings};
 }
 return undefined;
}
