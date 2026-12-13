import {processSource,type SampleRange,type SourceOperation} from './sourceEditing';
import {processSourceUtility,type SourceUtility} from './sourceRepair';

export type SourceReplayUtilityOperation=SourceOperation|Exclude<SourceUtility,'repair'>;
export interface SourceReplayUtilityRequest {
 channels:Float32Array[];
 ranges:SampleRange[];
 operation:SourceReplayUtilityOperation;
 channel:number;
 targetDb:number;
 rate:number;
}
const basic=new Set<string>(['normalize','silence','dc','fade']);
const utilities=new Set<string>(['invert','swap','mono','leftToRight','rightToLeft']);

/** This worker serves the existing bounded replay profile. Validate dimensions
 * and settings before copying or posting; sample inspection stays in the worker. */
export function validateSourceReplayUtility(request:SourceReplayUtilityRequest){
 const {channels,ranges,operation,channel,targetDb,rate}=request,frames=channels?.[0]?.length??0;
 if(!basic.has(operation)&&!utilities.has(operation))throw new Error('sourceRecall.unsupported');
 if(!Array.isArray(channels)||![1,2].includes(channels.length)||![44100,48000].includes(rate)||!frames||frames>rate*30||!Number.isInteger(channel)||channel< -1||channel>=channels.length||!Number.isFinite(targetDb)||targetDb< -60||targetDb>0)throw new Error('sourceRecall.format');
 for(const plane of channels)if(!(plane instanceof Float32Array)||plane.length!==frames)throw new Error('sourceRecall.format');
 if(!Array.isArray(ranges)||!ranges.length||ranges.length>64)throw new Error('sourceRecall.format');
 for(const range of ranges)if(!range||!Number.isSafeInteger(range.start)||!Number.isSafeInteger(range.end)||range.start<0||range.end<=range.start||range.end>frames)throw new Error('sourceRecall.format');
 if(utilities.has(operation)&&operation!=='invert'&&(channels.length!==2||channel!==-1))throw new Error('sourceRecall.format');
 return frames;
}

/** Run unchanged source-editor math on worker-owned input. No original buffer,
 * source clock, selection rule or channel-count change is introduced. */
export function processSourceReplayUtility(request:SourceReplayUtilityRequest):Float32Array[]{
 validateSourceReplayUtility(request);
 const {channels,ranges,operation,channel,targetDb,rate}=request;
 const result=basic.has(operation)
  ?processSource(channels,ranges,operation as SourceOperation,channel,targetDb,Math.round(rate*.005))
  :processSourceUtility(channels,ranges,operation as SourceUtility,channel,rate);
 for(const plane of result)for(const value of plane)if(!Number.isFinite(value))throw new Error('sourceRecall.format');
 return result;
}
