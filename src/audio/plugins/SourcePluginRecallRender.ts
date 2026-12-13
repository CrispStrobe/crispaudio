import {sourcePluginRecallSelection,sourceRecallEffect,SOURCE_PLUGIN_RECALL_BYTES,SOURCE_REPLAY_BASIC,SOURCE_REPLAY_UTILITIES,type SourcePluginRecallPlan,type SourcePluginRecallSelection} from '../../lib/sourcePluginRecall';
import {runSourceReplayUtility} from '../../lib/runSourceReplayUtility';
import type {SourceReplayUtilityOperation} from '../../lib/sourceReplayUtility';
import {maskOwnedSourceReplayPcm,sourceReplayPcmShape,validateSourceReplayPcm} from '../../lib/sourceReplayPcm';
import {renderSourcePluginPass} from '../engine/SourcePluginWaveform';
import {renderSourceFilter} from '../engine/SourceFilter';
import {runSourceRestoration} from '../../lib/runSourceRestoration';
import {sourceReplayProcessor} from '../../lib/sourceReplayProcessors';
import type {PluginRecipe} from '../../types/audio';

/** Fresh original-based ordered replay. Never use a prior preview/output or a
 * helper's transient post-render state as input to a later editing pass. */
export async function renderSourcePluginRecall(plan:SourcePluginRecallPlan,recipe:PluginRecipe,selection:SourcePluginRecallSelection,signal:AbortSignal){
 const selected=sourcePluginRecallSelection(plan,selection);sourceRecallEffect(recipe);signal.throwIfAborted();
 if(recipe.id!==plan.recipe.id)throw new Error('sourceRecall.format');
 recipe=structuredClone(recipe);
 if(!plan.mixed){
  const result=await renderSourcePluginPass({...plan.input,effect:sourceRecallEffect(recipe)},signal,SOURCE_PLUGIN_RECALL_BYTES);signal.throwIfAborted();
  const edited={...recipe,latency:result.latency};sourceRecallEffect(edited);
  const pcm=await maskOwnedSourceReplayPcm(plan.input.channels,result.pcm,selected,signal);
  await validateSourceReplayPcm(pcm,plan.original.channels,plan.outputFrames,signal);
  if(edited.id!==plan.recipe.id)throw new Error('sourceRecall.format');
  return {pcm,recipe:structuredClone(edited),selection:selected};
 }
 let pcm:Float32Array[]=Array.from({length:plan.original.channels},(_,ch)=>plan.original.buffer.getChannelData(ch).subarray(plan.firstWindow.start,plan.firstWindow.start+plan.firstWindow.frames)),start=plan.firstWindow.start,edited=recipe;
 for(let index=0;index<plan.operations.length;index++){
  signal.throwIfAborted();const op=plan.operations[index],window=op.window!,crop=window.start-start;
  pcm=pcm.map(c=>c.subarray(crop,crop+window.frames));start=window.start;
  const mask=index===plan.operationIndex?selected:op;
  if(op.type==='plugin'){
   const saved=index===plan.operationIndex?recipe:op.plugin!,result=await renderSourcePluginPass({channels:pcm,sampleRate:plan.rate,effect:sourceRecallEffect(saved)},signal,SOURCE_PLUGIN_RECALL_BYTES);signal.throwIfAborted();
   if(!Number.isFinite(result.latency)||result.latency<0||result.latency>10)throw new Error('sourceRecall.format');
   pcm=await maskOwnedSourceReplayPcm(pcm,result.pcm,mask,signal);
   if(index===plan.operationIndex)edited={...recipe,latency:result.latency};
  }else{
   const processor=sourceReplayProcessor(op,pcm,plan.rate,SOURCE_PLUGIN_RECALL_BYTES);
   if(processor?.kind==='filter')pcm=await renderSourceFilter(pcm,op.ranges,op.channel,plan.rate,processor.settings,signal,SOURCE_PLUGIN_RECALL_BYTES);
   else if(processor?.kind==='restoration')pcm=(await runSourceRestoration(pcm,op.ranges,plan.rate,op.channel,processor.settings,signal)).channels;
   else if(SOURCE_REPLAY_BASIC.has(op.type)||SOURCE_REPLAY_UTILITIES.has(op.type))pcm=await runSourceReplayUtility(pcm,op.ranges,op.type as SourceReplayUtilityOperation,op.channel,op.targetDb,plan.rate,signal);
   else throw new Error('sourceRecall.unsupported');
  }
  // A cancelled or malformed worker/offline reply must not reach a later
  // plug-in, nor be repaired by a later crop or utility before publication.
  await validateSourceReplayPcm(pcm,plan.original.channels,window.frames,signal);
  // Give queued UI actions an opportunity even after a short stage.
  await new Promise(resolve=>setTimeout(resolve,0));signal.throwIfAborted();
 }
 // The last full window has already been scanned cooperatively. Avoid another
 // synchronous scan of every sample while preparing the final owned result.
 sourceReplayPcmShape(pcm,plan.original.channels,plan.outputFrames);sourceRecallEffect(edited);
 if(edited.id!==plan.recipe.id)throw new Error('sourceRecall.format');
 return {pcm,recipe:structuredClone(edited),selection:selected};
}
