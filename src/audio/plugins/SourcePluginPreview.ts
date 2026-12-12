import {renderOwnedSourcePluginPass} from './SourcePluginPass';
import type {NativeSourceInput} from '../engine/NativeSourceAudition';

/** Existing native source-helper admission, separate from automatic waveform
 * and saved-effect recall budgets. This is a staged-file bound, not peak RAM. */
export const SOURCE_PLUGIN_PREVIEW_FILE_BYTES=256*1024*1024;
export type SourcePluginPreviewInput=Omit<NativeSourceInput,'range'>;

export function sourcePluginPreviewPlan(input:SourcePluginPreviewInput){
 const {channels,sampleRate,effect}=input,frames=channels[0]?.length??0;
 if(!Number.isSafeInteger(sampleRate)||sampleRate<8000||sampleRate>192000||![1,2].includes(channels.length)||!frames||frames/sampleRate>120||channels.some(c=>!(c instanceof Float32Array)||c.length!==frames))throw new Error('Unsupported plug-in preview source');
 // Offline state and parameter payloads use the native request limits, not the
 // much smaller limits for live automation packets/native timeline racks.
 if(typeof effect.pluginId!=='string'||!effect.pluginId||typeof effect.state!=='string'||!effect.enabled||effect.parameterAutomation!==undefined||!effect.parameters||typeof effect.parameters!=='object'||Array.isArray(effect.parameters)||Object.values(effect.parameters).some(value=>typeof value!=='number'||!Number.isFinite(value)))throw new Error('Invalid plug-in preview settings');
 const maxFileBytes=frames*channels.length*4+65536;
 if(maxFileBytes>SOURCE_PLUGIN_PREVIEW_FILE_BYTES)throw new Error('Plug-in preview file exceeds its budget');
 return {frames,range:{start:0,end:frames},maxFileBytes};
}

/** Render the visible decoded clip once, from the restored plug-in base state.
 * Output must keep its source rate, channel count and exact frame count: no
 * resampling, padding or truncation can disguise a changed helper format.
 * The editor applies range/channel masks only after this full-window pass. */
export function renderSourcePluginPreview(input:SourcePluginPreviewInput,signal:AbortSignal){
 return renderOwnedSourcePluginPass(input,signal,sourcePluginPreviewPlan);
}
