import {renderOwnedSourcePluginPass,waitSourcePluginPasses} from '../plugins/SourcePluginPass';
import {validNativeEffects} from '../../lib/nativeEffects';
import type {NativeSourceInput} from './NativeSourceAudition';

export const SOURCE_PLUGIN_WAVEFORM_BYTES=64*1024*1024;
/** Allocation estimate includes encode/IPC/decode/copy overlap and ten seconds
 * of helper latency padding. Plug-in internals are outside this PCM estimate. */
export function sourcePluginWaveformPlan(input:NativeSourceInput,budget=SOURCE_PLUGIN_WAVEFORM_BYTES){
 const {channels,sampleRate,effect}=input,frames=channels[0]?.length??0,range=input.range??{start:0,end:frames};
 if(![44100,48000].includes(sampleRate)||![1,2].includes(channels.length)||!frames||frames/sampleRate>120||channels.some(c=>!(c instanceof Float32Array)||c.length!==frames)||!validNativeEffects([effect])||!effect.enabled||effect.parameterAutomation!==undefined||!Number.isInteger(range.start)||!Number.isInteger(range.end)||range.start<0||range.end<=range.start||range.end>frames)throw new Error('Unsupported plug-in waveform snapshot');
 const pcmBytes=frames*channels.length*4,estimatedBytes=pcmBytes*8+sampleRate*channels.length*4*20+65536;
 if(!Number.isFinite(budget)||estimatedBytes>budget)throw new Error('Plug-in waveform snapshot memory limit reached');
 return {frames,range,estimatedBytes,maxFileBytes:pcmBytes+65536};
}
export const waitSourcePluginWaveforms=waitSourcePluginPasses;
/** Fresh source-rate, display-only render. No playback command, saved source,
 * transient DSP state or monitor control is read or mutated. Owned input files
 * are always rolled back; the returned PCM never enables Apply. */
export async function renderSourcePluginWaveform(input:NativeSourceInput,signal:AbortSignal){
 return (await renderSourcePluginPass(input,signal)).pcm;
}
/** Shared owned offline pass. Recipe preparation has a separately admitted budget;
 * callers own any later editor publication. Returned state never seeds a pass. */
export async function renderSourcePluginPass(input:NativeSourceInput,signal:AbortSignal,budget=SOURCE_PLUGIN_WAVEFORM_BYTES){
 return renderOwnedSourcePluginPass(input,signal,value=>sourcePluginWaveformPlan(value,budget));
}
