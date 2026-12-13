import {processSourceReplayUtility,type SourceReplayUtilityRequest} from './sourceReplayUtility';

self.onmessage=(event:MessageEvent<SourceReplayUtilityRequest>)=>{
 try{
  const channels=processSourceReplayUtility(event.data);
  self.postMessage({channels},{transfer:channels.map(plane=>plane.buffer)});
 }catch(error){self.postMessage({error:error instanceof Error?error.message:String(error)});}
};
