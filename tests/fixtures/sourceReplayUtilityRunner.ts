import {processOwnedSourceReplayUtility,type SourceReplayUtilityOperation} from '../../src/lib/sourceReplayUtility';
import type {SampleRange} from '../../src/lib/sourceEditing';

/** Use fresh copies and the real owned worker math in jsdom replay/UI tests. Worker lifecycle and
 * transferable ownership have dedicated runner tests and Chromium checks. */
export async function runSourceReplayUtility(channels:Float32Array[],ranges:SampleRange[],operation:SourceReplayUtilityOperation,channel:number,targetDb:number,rate:number,signal:AbortSignal){
 signal.throwIfAborted();return processOwnedSourceReplayUtility({channels:channels.map(plane=>new Float32Array(plane)),ranges,operation,channel,targetDb,rate});
}
