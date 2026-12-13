// Isolated Linux Chromium observations of production saved-effect replay.
// Native helper/Tauri IPC are synthetic, with actual owned files and binary
// transfers. Timings and process memory are observations, never device limits.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,unlinkSync,rmSync,statSync,existsSync,mkdirSync,readlinkSync,realpathSync} from 'node:fs';
import {tmpdir,cpus,totalmem,platform,release} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {createHash} from 'node:crypto';
import {createServer} from 'vite';

const ownRoot=resolve(fileURLToPath(new URL('..',import.meta.url))),args=process.argv.slice(2),selected=[];
let root=ownRoot,output,profileCpu=false,sustainedCycles=0;
for(let i=0;i<args.length;i++){
 if(args[i]==='--root')root=resolve(args[++i]);
 else if(args[i]==='--output')output=resolve(args[++i]);
 else if(args[i]==='--profile')selected.push(args[++i]);
 else if(args[i]==='--profile-cpu')profileCpu=true;
 else if(args[i]==='--sustained-cycles'){
  const value=args[++i];assert.ok(/^(?:[1-9]|10)$/.test(value??''),'--sustained-cycles requires an integer from 1 to 10');sustainedCycles=Number(value);
 }
 else if(args[i]==='--help'){console.log('node scripts/measure-source-replay.mjs [--root BASELINE_WORKTREE] [--output JSON] [--profile utilities-48000-2-30] [--profile-cpu | --sustained-cycles 1..10]');process.exit(0);}
 else throw new Error(`Unknown argument ${args[i]}`);
}
assert.equal(platform(),'linux','Process measurements require Linux /proc');
assert.ok(!profileCpu||output,'--profile-cpu requires --output for the raw CPU profiles');
assert.ok(!profileCpu||!sustainedCycles,'Keep CPU profiling and sustained natural-release measurements separate');
const modulePath=process.env.CRISPAUDIO_PLAYWRIGHT_MODULE;
assert.ok(modulePath,'Set CRISPAUDIO_PLAYWRIGHT_MODULE to the Playwright index.mjs module');
const {chromium}=await import(pathToFileURL(modulePath).href),scratch=mkdtempSync(join(tmpdir(),'crispaudio-replay-measurement-'));
const profiles=[];
for(const workload of ['utilities','processors'])for(const rate of [44100,48000])for(const channels of [1,2])for(const seconds of [1,30]){
 const id=`${workload}-${rate}-${channels}-${seconds}`;if(!selected.length||selected.includes(id))profiles.push({id,workload,rate,channels,seconds});
}
assert.ok(profiles.length&&selected.every(id=>profiles.some(profile=>profile.id===id)),'Unknown or empty measurement profile');

// Sampling lives outside the synthetic helper's event loop. The task/children
// proc files are absent on some kernels; walk readable PPid relationships and
// verify actual browser/renderer coverage against CDP at each phase boundary.
const samplingCode=String.raw`
import {parentPort,workerData} from 'node:worker_threads';
import {readFileSync,readdirSync} from 'node:fs';
let active,samples=[],failures=[],expectedStart=[];
function gone(error){return error.code==='ENOENT'||error.code==='ESRCH';}
function sample(){
 const children=new Map();
 for(const name of readdirSync('/proc'))if(/^\d+$/.test(name)){
  try{
   const status=readFileSync('/proc/'+name+'/status','utf8'),parent=status.match(/^PPid:\s+(\d+)/m);
   if(!parent)throw Error('Missing PPid for process '+name);
   const list=children.get(Number(parent[1]))??[];list.push(Number(name));children.set(Number(parent[1]),list);
  }catch(error){if(!gone(error))throw error;}
 }
 const discovered=new Set(),pending=[workerData.pid],processIds=[],vanishedProcessIds=[];let rssKiB=0,pssKiB=0;
 while(pending.length){const pid=pending.pop();if(discovered.has(pid))continue;discovered.add(pid);pending.push(...(children.get(pid)??[]));
  try{
   const memory=readFileSync('/proc/'+pid+'/smaps_rollup','utf8'),rss=memory.match(/^Rss:\s+(\d+)/m),pss=memory.match(/^Pss:\s+(\d+)/m);
   if(!rss||!pss)throw Error('Missing Chromium process memory for '+pid);
   rssKiB+=Number(rss[1]);pssKiB+=Number(pss[1]);processIds.push(pid);
  }catch(error){if(!gone(error))throw error;vanishedProcessIds.push(pid);}
 }
 if(!processIds.includes(workerData.pid)||!rssKiB||!pssKiB)throw Error('Missing Chromium browser memory');
 return {rssKiB,pssKiB,processes:processIds.length,processIds:processIds.sort((a,b)=>a-b),vanishedProcessIds,at:performance.now()};
}
function capture(){if(active){try{samples.push(sample());}catch(error){failures.push(String(error));}}}
function coverage(expected,actual){
 const sampled=actual?.processIds??[],missing=expected.filter(process=>!sampled.includes(process.id));
 const browserReadable=expected.some(process=>process.type==='browser'&&sampled.includes(process.id)),rendererReadable=expected.some(process=>process.type==='renderer'&&sampled.includes(process.id));
 if(missing.length||!browserReadable||!rendererReadable)failures.push('Incomplete Chromium process coverage: '+JSON.stringify({missing,browserReadable,rendererReadable}));
 return {expected,missing,browserReadable,rendererReadable};
}
const timer=setInterval(capture,10);
parentPort.on('message',message=>{
 if(message.kind==='start'){active=message.id;samples=[];failures=[];expectedStart=message.expected;capture();parentPort.postMessage({id:message.id,kind:'started'});}
 if(message.kind==='end'){
  capture();active=undefined;
  const first=samples[0],last=samples.at(-1),gaps=samples.slice(1).map((value,index)=>value.at-samples[index].at);
  const startCoverage=coverage(expectedStart,first),endCoverage=coverage(message.expected,last),sampledProcessIds=[...new Set(samples.flatMap(value=>value.processIds))].sort((a,b)=>a-b),vanishedProcessIds=[...new Set(samples.flatMap(value=>value.vanishedProcessIds))].sort((a,b)=>a-b);
  parentPort.postMessage({id:message.id,kind:'ended',result:{sampleCount:samples.length,first,last,peakRssKiB:Math.max(...samples.map(v=>v.rssKiB)),peakPssKiB:Math.max(...samples.map(v=>v.pssKiB)),minProcesses:Math.min(...samples.map(v=>v.processes)),maxProcesses:Math.max(...samples.map(v=>v.processes)),maxSampleGapMs:Math.max(0,...gaps),sampledProcessIds,vanishedProcessIds,startCoverage,endCoverage,completeCoverage:failures.length===0,failures}});
 }
 if(message.kind==='stop'){clearInterval(timer);parentPort.close();}
});`;
function memorySampler(pid){
 const worker=new Worker(new URL('data:text/javascript,'+encodeURIComponent(samplingCode)),{workerData:{pid}}),waiting=new Map();let serial=0;
 worker.on('message',message=>{const callback=waiting.get(message.id);if(callback){waiting.delete(message.id);callback.resolve(message);}});
 worker.on('error',error=>{for(const pending of waiting.values())pending.reject(error);waiting.clear();});
 const send=(kind,expected)=>new Promise((resolve,reject)=>{const id=++serial;waiting.set(id,{resolve,reject});worker.postMessage({kind,id,expected});});
 return {start:expected=>send('start',expected),end:async expected=>{const {result}=await send('end',expected);assert.deepEqual(result.failures,[],'Chromium memory coverage failed; incomplete totals must not be reported');return result;},close:()=>worker.terminate()};
}

function browserOwner(pid){
 const executable=readlinkSync('/proc/'+pid+'/exe'),command=readFileSync('/proc/'+pid+'/cmdline','utf8').split('\0'),ancestors=[];let current=pid;
 while(current&&current!==process.pid&&!ancestors.includes(current)){
  ancestors.push(current);const status=readFileSync('/proc/'+current+'/status','utf8'),parent=status.match(/^PPid:\s+(\d+)/m);assert.ok(parent,'Missing browser owner ancestry');current=Number(parent[1]);
 }
 assert.equal(current,process.pid,'CDP browser PID is not owned by this Playwright launcher');
 assert.ok(command.includes('--remote-debugging-pipe'),'CDP browser PID is not the launched Chromium process');
 if(process.env.CRISPAUDIO_CHROME_EXECUTABLE)assert.equal(realpathSync(executable),realpathSync(process.env.CRISPAUDIO_CHROME_EXECUTABLE),'CDP PID executable differs from configured Chromium');
 return {browserPid:pid,launcherPid:process.pid,ancestorPids:[...ancestors,process.pid],executable,ownedByLauncher:true,remoteDebuggingPipe:true};
}

function cpuSummary(profile){
 const nodes=new Map(profile.nodes.map(node=>[node.id,node])),frames=new Map();let totalSampledUs=0;
 for(let index=0;index<(profile.samples?.length??0);index++){
  const node=nodes.get(profile.samples[index]),duration=profile.timeDeltas?.[index]??0;if(!node)continue;
  const frame=node.callFrame,key=JSON.stringify([frame.functionName,frame.url,frame.lineNumber,frame.columnNumber]);
  const entry=frames.get(key)??{functionName:frame.functionName||'(anonymous)',url:frame.url,line:frame.lineNumber<0?null:frame.lineNumber+1,column:frame.columnNumber<0?null:frame.columnNumber+1,samples:0,selfTimeUs:0};
  entry.samples++;entry.selfTimeUs+=duration;totalSampledUs+=duration;frames.set(key,entry);
 }
 return {sampleIntervalUs:1000,samples:profile.samples?.length??0,elapsedUs:profile.endTime-profile.startTime,totalSampledUs,topSelfTime:[...frames.values()].sort((a,b)=>b.selfTimeUs-a.selfTimeUs).slice(0,40)};
}

const conversions=new Map(),outputs=new Set();let serial=0,helperRenders=0,binaryInputBytes=0,binaryOutputBytes=0;
function wav(bytes){
 assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.equal(bytes.toString('ascii',8,12),'WAVE');let format,data;
 for(let at=12;at+8<=bytes.length;){const id=bytes.toString('ascii',at,at+4),size=bytes.readUInt32LE(at+4),start=at+8;assert.ok(start+size<=bytes.length);if(id==='fmt ')format={code:bytes.readUInt16LE(start),channels:bytes.readUInt16LE(start+2),rate:bytes.readUInt32LE(start+4),bits:bytes.readUInt16LE(start+14)};if(id==='data')data=bytes.subarray(start,start+size);at=start+size+(size&1);}
 assert.ok(format&&data);assert.equal(format.code,3);assert.equal(format.bits,32);const frames=data.length/(format.channels*4);assert.ok(Number.isInteger(frames));return {...format,frames,data};
}
function idle(){assert.equal(conversions.size,0,'Owned input transactions survived');assert.equal(outputs.size,0,'Helper output files survived');}
async function native(command,args){
 if(command==='recording_conversion_begin'){assert.ok(!conversions.has(args.token));conversions.set(args.token,[]);return null;}
 if(command==='recording_conversion_finish'){assert.equal(args.keep,false,'A measurement must not publish');assert.ok(conversions.has(args.token));for(const path of conversions.get(args.token))unlinkSync(path);conversions.delete(args.token);return null;}
 if(command==='audio_unit_plugin'){
  assert.equal(args.operation,'plugin-render');const request=args.request;
  assert.ok([...conversions.values()].some(paths=>paths.includes(request.path)),'Helper input is not owned');assert.equal(request.id,'vst3:measurement-gain');assert.equal(request.state,'measurement-initial-state');assert.equal(request.offset,0);assert.equal(request.bypass,false);
  const bytes=readFileSync(request.path),input=wav(bytes);assert.equal(request.duration,input.frames/input.rate);
  // An ordinary source-rate gain helper. Read/write the same binary WAV without
  // JSON numeric arrays or PCM copies through the Playwright binding.
  for(let offset=0;offset<input.data.length;offset+=4){const sample=input.data.readFloatLE(offset);assert.ok(Number.isFinite(sample));input.data.writeFloatLE(sample*request.parameters.gain,offset);}
  const path=join(scratch,`helper-${++serial}.wav`);writeFileSync(path,bytes);outputs.add(path);helperRenders++;
  return {path,sampleRate:input.rate,frames:input.frames,latency:0,state:'ignored-post-render-state'};
 }
 if(command==='plugin:fs|stat'){assert.ok(outputs.has(args.path));return {isFile:true,isDirectory:false,isSymlink:false,size:statSync(args.path).size,mtime:null,atime:null,birthtime:null};}
 if(command==='plugin:fs|remove'){assert.ok(outputs.has(args.path));unlinkSync(args.path);outputs.delete(args.path);return null;}
 if(command==='cancel_media_job')return true;
 throw new Error(`Unexpected measurement command ${command}`);
}
const fixtureSource=readFileSync(join(ownRoot,'scripts/fixtures/source-replay-measurement.mjs'),'utf8');
const plugin={name:'source-replay-measurement',resolveId(id){if(id==='/source-replay-measurement-fixture.mjs')return '\0source-replay-measurement-fixture';},load(id){if(id==='\0source-replay-measurement-fixture')return fixtureSource;},configureServer(server){
 server.middlewares.use('/source-replay-measurement',async(request,response,next)=>{
  try{
   const url=new URL(request.url,'http://127.0.0.1');
   if(url.pathname==='/write'){
    const token=url.searchParams.get('token');assert.ok(conversions.has(token));const chunks=[];for await(const chunk of request)chunks.push(chunk);const bytes=Buffer.concat(chunks);assert.ok(bytes.length<=256*1024*1024);const path=join(scratch,`owned-${++serial}.wav`);writeFileSync(path,bytes);conversions.get(token).push(path);binaryInputBytes+=bytes.length;response.setHeader('content-type','application/json');response.end(JSON.stringify(path));return;
   }
   if(url.pathname==='/read'){
    const path=url.searchParams.get('path');assert.ok(outputs.has(path));const bytes=readFileSync(path);binaryOutputBytes+=bytes.length;response.setHeader('content-type','application/octet-stream');response.end(bytes);return;
   }
   if(url.pathname==='/'||url.pathname===''){
    response.setHeader('content-type','text/html');response.end(await server.transformIndexHtml('/source-replay-measurement','<!doctype html><html><body><script type="module" src="/source-replay-measurement-fixture.mjs"></script></body></html>'));return;
   }
   next();
  }catch(error){response.statusCode=500;response.end(String(error));}
 });
}};
const server=await createServer({root,configFile:false,plugins:[plugin],cacheDir:join(scratch,'vite-cache'),logLevel:'error',server:{host:'127.0.0.1',port:0,strictPort:false,watch:null},optimizeDeps:{noDiscovery:true,include:[]}});
const sourceHash=createHash('sha256');
for(const path of execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard','--','src'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean).toSorted())if(existsSync(join(root,path)))sourceHash.update(path+'\0').update(readFileSync(join(root,path))).update('\0');
const harnessFiles=['scripts/measure-source-replay.mjs','scripts/fixtures/source-replay-measurement.mjs'],harnessHash=createHash('sha256');
for(const path of harnessFiles.toSorted())harnessHash.update(path+'\0').update(readFileSync(join(ownRoot,path))).update('\0');
const report={schema:2,scope:'Linux Chromium production source replay with generated resident PCM, real Web Audio/restoration workers, and synthetic owned external helper/Tauri IPC over binary HTTP. No native DSP, Wry, physical, signed/mobile or device acceptance.',memoryMethod:'Owned Chromium descendant process tree discovered through Linux /proc PPid relationships and sampled in a separate Node worker every 10 ms via smaps_rollup. Successful reads are checked against CDP process IDs at each phase boundary, including the browser and a renderer; incomplete coverage fails the run. RSS sums double-count shared pages; PSS apportions them. Peaks are sampled observations, not memory caps. Node/Vite/synthetic helper memory is excluded. Post-release forced GC is separate from natural release.',transferMethod:'Actual raw WAV uploads and downloads over local binary HTTP; no numeric PCM arrays cross Playwright. This exercises the production encode/stage/read/decode/copy path but does not measure real Tauri IPC.',machine:{os:platform(),kernel:release(),architecture:process.arch,cpu:cpus()[0]?.model,logicalCpus:cpus().length,totalMemoryBytes:totalmem(),node:process.version},commit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),productionDirty:execFileSync('git',['status','--porcelain','--','src'],{cwd:root,encoding:'utf8'}).trim()!=='',productionContentSha256:sourceHash.digest('hex'),profiles:[]};
Object.assign(report,{harnessContentSha256:harnessHash.digest('hex'),harnessCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:ownRoot,encoding:'utf8'}).trim(),harnessDirty:execFileSync('git',['status','--porcelain','--',...harnessFiles],{cwd:ownRoot,encoding:'utf8'}).trim()!==''});
if(sustainedCycles)report.sustained={cyclesPerProfile:sustainedCycles,replaysPerCycle:2,quietMs:500,method:'After the normal two replays and cancellation checks, repeatedly rebuild the same fixture in the same page, replay twice, release all fixture references, and sample an unforced quiet interval. Forced GC runs only after the final cycle. Per-phase memory and heartbeat are observations, not leak or admission thresholds.'};
if(profileCpu)report.cpuDiagnostic='CDP main-page CPU sampling at 1000 microseconds and binary bridge/decode timestamps during firstReplay only. Profiling adds overhead; these timings are diagnostic and separate from the normal matrix.';
let browser,sampler;
try{
 await server.listen();const port=server.httpServer.address().port;
 for(const profile of profiles){
  idle();console.error(`Source replay measurement: ${profile.id}`);
  browser=await chromium.launch({headless:true,executablePath:process.env.CRISPAUDIO_CHROME_EXECUTABLE,args:['--no-sandbox','--mute-audio','--disable-dev-shm-usage']});
  report.chromium=browser.version();const page=await browser.newPage();page.setDefaultTimeout(180000);const errors=[];page.on('pageerror',error=>errors.push(String(error)));
  await page.exposeFunction('replayNative',native);
  await page.addInitScript(profileCpu=>{
   const mark=(stage,started,extra={})=>{if(profileCpu&&window.replayCpuDiagnosticActive)window.replayCpuDiagnostics.push({stage,startedMs:started,finishedMs:performance.now(),...extra});};
   if(profileCpu){
    window.replayCpuDiagnostics=[];window.replayCpuDiagnosticActive=false;
    const decode=OfflineAudioContext.prototype.decodeAudioData;
    OfflineAudioContext.prototype.decodeAudioData=function(...args){
     const started=performance.now(),inputBytes=args[0]?.byteLength,result=decode.apply(this,args);
     mark('decodeAudioData-call-return',started,{inputBytes});
     return result.then(value=>{mark('decodeAudioData-settled',started,{inputBytes,frames:value.length,channels:value.numberOfChannels});return value;},error=>{mark('decodeAudioData-rejected',started,{inputBytes,error:String(error)});throw error;});
    };
   }
   Object.defineProperty(navigator,'platform',{get:()=> 'MacIntel'});
   Object.defineProperty(navigator,'mediaDevices',{value:{enumerateDevices:async()=>[],getUserMedia:async()=>{throw new Error('Microphone forbidden in replay measurement');},addEventListener(){},removeEventListener(){}}});
   window.__TAURI_INTERNALS__={metadata:{currentWebview:{label:'main'},currentWindow:{label:'main'}},transformCallback:()=>1,convertFileSrc:path=>path,invoke:async(command,args,options)=>{
    if(command==='recording_conversion_write'){
     if(!profileCpu){const response=await fetch('/source-replay-measurement/write?token='+encodeURIComponent(options.headers['x-conversion-token']),{method:'POST',body:new Blob([args],{type:'application/octet-stream'})});if(!response.ok)throw Error(await response.text());return response.json();}
     const started=performance.now(),pending=fetch('/source-replay-measurement/write?token='+encodeURIComponent(options.headers['x-conversion-token']),{method:'POST',body:new Blob([args],{type:'application/octet-stream'})});mark('binary-write-fetch-call-return',started,{inputBytes:args.byteLength});
     const response=await pending;mark('binary-write-response',started);if(!response.ok)throw Error(await response.text());const path=await response.json();mark('binary-write-settled',started);return path;
    }
    if(command==='plugin:fs|read_file'){
     if(!profileCpu){const response=await fetch('/source-replay-measurement/read?path='+encodeURIComponent(args.path));if(!response.ok)throw Error(await response.text());return response.arrayBuffer();}
     const started=performance.now(),pending=fetch('/source-replay-measurement/read?path='+encodeURIComponent(args.path));mark('binary-read-fetch-call-return',started);
     const response=await pending;mark('binary-read-response',started);if(!response.ok)throw Error(await response.text());const bufferStart=performance.now(),body=response.arrayBuffer();mark('binary-read-arrayBuffer-call-return',bufferStart);
     const bytes=await body;mark('binary-read-settled',started,{outputBytes:bytes.byteLength});return bytes;
    }
    return window.replayNative(command,args);
   }};
  },profileCpu);
  await page.goto(`http://127.0.0.1:${port}/source-replay-measurement/`);await page.waitForFunction(()=>window.replayMeasurementReady);
  const cdp=await browser.newBrowserCDPSession(),processes=async()=>(await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(({id,type})=>({id,type})),processInfo=await processes(),pid=processInfo.find(process=>process.type==='browser')?.id;assert.ok(pid,'Missing browser process ID');const processOwner=browserOwner(pid);sampler=memorySampler(pid);
  const pageCdp=await page.context().newCDPSession(page),phases={},before={helperRenders,binaryInputBytes,binaryOutputBytes};let firstReplayCpu,firstReplayDiagnostics;
  async function phase(name,action){await page.evaluate(()=>{window.replayHeartbeat=null;});await sampler.start(await processes());let result;try{result=await action();}finally{phases[name]={memory:await sampler.end(await processes())};}phases[name].result=result;phases[name].heartbeat=await page.evaluate(()=>window.replayHeartbeat??null);idle();return result;}
  await phase('idle',()=>page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,100))));
  await phase('setup',()=>page.evaluate(profile=>window.replayMeasurement.setup(profile),profile));
  const inputDigest=await page.evaluate(()=>window.replayMeasurement.inputDigest());
  if(profileCpu){
   await pageCdp.send('Profiler.enable');await pageCdp.send('Profiler.setSamplingInterval',{interval:1000});
   await page.evaluate(()=>{window.replayCpuDiagnostics=[];window.replayCpuDiagnosticActive=true;});
   await pageCdp.send('Profiler.start');
  }
  try{await phase('firstReplay',()=>page.evaluate(()=>window.replayMeasurement.replay()));}
  finally{if(profileCpu){
   const {profile:cpuProfile}=await pageCdp.send('Profiler.stop');await pageCdp.send('Profiler.disable');
   firstReplayDiagnostics=await page.evaluate(()=>{window.replayCpuDiagnosticActive=false;return window.replayCpuDiagnostics;});
   const cpuFile=output.replace(/\.json$/,'')+'.'+profile.id+'.cpuprofile';mkdirSync(dirname(cpuFile),{recursive:true});writeFileSync(cpuFile,JSON.stringify(cpuProfile)+'\n');
   firstReplayCpu={...cpuSummary(cpuProfile),rawProfile:cpuFile.split('/').at(-1)};
  }}
  const firstDigest=await page.evaluate(()=>window.replayMeasurement.outputDigest());
  await phase('secondReplay',()=>page.evaluate(()=>window.replayMeasurement.replay()));const secondDigest=await page.evaluate(()=>window.replayMeasurement.outputDigest());assert.deepEqual(secondDigest,firstDigest,'Repeated replay changed PCM');
  await phase('timerCancellation',()=>page.evaluate(()=>window.replayMeasurement.cancel('timer')));
  if(profile.workload==='processors')await phase('workerCancellation',()=>page.evaluate(()=>window.replayMeasurement.cancel('worker')));
  assert.deepEqual(await page.evaluate(()=>window.replayMeasurement.inputDigest()),inputDigest,'Retained original/derivative changed');
  await phase('release',()=>page.evaluate(()=>window.replayMeasurement.release()));
  const sustained=[];
  if(sustainedCycles){
   const quiet=()=>page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,500)));
   await phase('beforeSustainedQuiet',quiet);
   for(let cycle=1;cycle<=sustainedCycles;cycle++){
    const prefix='sustained'+cycle,counts={helperRenders,binaryInputBytes,binaryOutputBytes};
    await phase(prefix+'Setup',()=>page.evaluate(profile=>window.replayMeasurement.setup(profile),profile));
    assert.deepEqual(await page.evaluate(()=>window.replayMeasurement.inputDigest()),inputDigest,'Rebuilt fixture changed retained input');
    const digests=[];
    for(let pass=1;pass<=2;pass++){
     await phase(prefix+'Replay'+pass,()=>page.evaluate(()=>window.replayMeasurement.replay()));
     const digest=await page.evaluate(()=>window.replayMeasurement.outputDigest());
     assert.deepEqual(digest,firstDigest,'Sustained replay changed PCM');
     digests.push(digest);
     assert.deepEqual(await page.evaluate(()=>window.replayMeasurement.inputDigest()),inputDigest,'Sustained replay changed retained input');
    }
    await phase(prefix+'Release',()=>page.evaluate(()=>window.replayMeasurement.release()));
    await phase(prefix+'Quiet',quiet);
    const renders=helperRenders-counts.helperRenders,inputBytes=binaryInputBytes-counts.binaryInputBytes,outputBytes=binaryOutputBytes-counts.binaryOutputBytes;
    assert.equal(renders,2,'Each sustained cycle must render the external effect twice');
    assert.ok(inputBytes>0&&outputBytes>0,'Missing sustained binary transfers');
    idle();
    sustained.push({cycle,outputSha256:digests,retainedInputIdentical:true,referencesReleased:true,helperRenders:renders,binaryInputBytes:inputBytes,binaryOutputBytes:outputBytes,remainingTransactions:conversions.size,remainingHelperFiles:outputs.size});
   }
  }
  await phase('afterForcedGc',async()=>{await pageCdp.send('HeapProfiler.collectGarbage');await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,100)));return {forcedGc:true};});
  assert.deepEqual(errors,[]);const row={...profile,processOwner,phases,helperRenders:helperRenders-before.helperRenders,binaryInputBytes:binaryInputBytes-before.binaryInputBytes,binaryOutputBytes:binaryOutputBytes-before.binaryOutputBytes,outputSha256:firstDigest,repeatIdentical:true,retainedInputIdentical:true,remainingTransactions:conversions.size,remainingHelperFiles:outputs.size,...(sustainedCycles?{inputSha256:inputDigest,sustained}:{}),...(profileCpu?{firstReplayCpu,firstReplayDiagnostics}:{})};report.profiles.push(row);
  await sampler.close();sampler=undefined;await browser.close();browser=undefined;
  if(output){mkdirSync(dirname(output),{recursive:true});writeFileSync(output,JSON.stringify(report,null,2)+'\n');}
 }
 report.completed=true;report.generatedAt=new Date().toISOString();
 if(output)writeFileSync(output,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report));
}finally{await sampler?.close();await browser?.close();await server.close();rmSync(scratch,{recursive:true,force:true});}
