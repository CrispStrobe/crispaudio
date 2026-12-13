// Isolated Linux Chromium observations of production saved-effect replay.
// Native helper/Tauri IPC are synthetic, with actual owned files and binary
// transfers. Timings and process memory are observations, never device limits.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,unlinkSync,rmSync,statSync,existsSync,mkdirSync} from 'node:fs';
import {tmpdir,cpus,totalmem,platform,release} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {createHash} from 'node:crypto';
import {createServer} from 'vite';

const ownRoot=resolve(fileURLToPath(new URL('..',import.meta.url))),args=process.argv.slice(2),selected=[];
let root=ownRoot,output;
for(let i=0;i<args.length;i++){
 if(args[i]==='--root')root=resolve(args[++i]);
 else if(args[i]==='--output')output=resolve(args[++i]);
 else if(args[i]==='--profile')selected.push(args[++i]);
 else if(args[i]==='--help'){console.log('node scripts/measure-source-replay.mjs [--root BASELINE_WORKTREE] [--output JSON] [--profile utilities-48000-2-30]');process.exit(0);}
 else throw new Error(`Unknown argument ${args[i]}`);
}
assert.equal(platform(),'linux','Process measurements require Linux /proc');
const modulePath=process.env.CRISPAUDIO_PLAYWRIGHT_MODULE;
assert.ok(modulePath,'Set CRISPAUDIO_PLAYWRIGHT_MODULE to the Playwright index.mjs module');
const {chromium}=await import(pathToFileURL(modulePath).href),scratch=mkdtempSync(join(tmpdir(),'crispaudio-replay-measurement-'));
const profiles=[];
for(const workload of ['utilities','processors'])for(const rate of [44100,48000])for(const channels of [1,2])for(const seconds of [1,30]){
 const id=`${workload}-${rate}-${channels}-${seconds}`;if(!selected.length||selected.includes(id))profiles.push({id,workload,rate,channels,seconds});
}
assert.ok(profiles.length&&selected.every(id=>profiles.some(profile=>profile.id===id)),'Unknown or empty measurement profile');

// Sampling lives outside the synthetic helper's event loop. Enumerate children
// of every task to include newly spawned workers/processes during each phase.
const samplingCode=String.raw`
import {parentPort,workerData} from 'node:worker_threads';
import {readFileSync,readdirSync} from 'node:fs';
let active,samples=[],failures=[];
function gone(error){return error.code==='ENOENT'||error.code==='ESRCH';}
function sample(){
 const ids=new Set(),pending=[workerData.pid];let rssKiB=0,pssKiB=0;
 while(pending.length){const pid=pending.pop();if(ids.has(pid))continue;ids.add(pid);
  try{
   const memory=readFileSync('/proc/'+pid+'/smaps_rollup','utf8');
   rssKiB+=Number(memory.match(/^Rss:\s+(\d+)/m)?.[1]??0);pssKiB+=Number(memory.match(/^Pss:\s+(\d+)/m)?.[1]??0);
   for(const task of readdirSync('/proc/'+pid+'/task')){
    try{const children=readFileSync('/proc/'+pid+'/task/'+task+'/children','utf8').trim();if(children)pending.push(...children.split(/\s+/).map(Number));}catch(error){if(!gone(error))throw error;}
   }
  }catch(error){if(!gone(error))throw error;}
 }
 if(!rssKiB||!pssKiB)throw Error('Missing Chromium process memory');
 return {rssKiB,pssKiB,processes:ids.size,at:performance.now()};
}
function capture(){if(active){try{samples.push(sample());}catch(error){failures.push(String(error));}}}
const timer=setInterval(capture,10);
parentPort.on('message',message=>{
 if(message.kind==='start'){active=message.id;samples=[];failures=[];capture();parentPort.postMessage({id:message.id,kind:'started'});}
 if(message.kind==='end'){
  capture();active=undefined;
  const first=samples[0],last=samples.at(-1),gaps=samples.slice(1).map((value,index)=>value.at-samples[index].at);
  parentPort.postMessage({id:message.id,kind:'ended',result:{sampleCount:samples.length,first,last,peakRssKiB:Math.max(...samples.map(v=>v.rssKiB)),peakPssKiB:Math.max(...samples.map(v=>v.pssKiB)),minProcesses:Math.min(...samples.map(v=>v.processes)),maxProcesses:Math.max(...samples.map(v=>v.processes)),maxSampleGapMs:Math.max(0,...gaps),failures}});
 }
 if(message.kind==='stop'){clearInterval(timer);parentPort.close();}
});`;
function memorySampler(pid){
 const worker=new Worker(new URL('data:text/javascript,'+encodeURIComponent(samplingCode)),{workerData:{pid}}),waiting=new Map();let serial=0;
 worker.on('message',message=>{const callback=waiting.get(message.id);if(callback){waiting.delete(message.id);callback.resolve(message);}});
 worker.on('error',error=>{for(const pending of waiting.values())pending.reject(error);waiting.clear();});
 const send=kind=>new Promise((resolve,reject)=>{const id=++serial;waiting.set(id,{resolve,reject});worker.postMessage({kind,id});});
 return {start:()=>send('start'),end:async()=>{const {result}=await send('end');assert.deepEqual(result.failures,[]);return result;},close:()=>worker.terminate()};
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
const report={schema:1,scope:'Linux Chromium production source replay with generated resident PCM, real Web Audio/restoration workers, and synthetic owned external helper/Tauri IPC over binary HTTP. No native DSP, Wry, physical, signed/mobile or device acceptance.',memoryMethod:'Dynamic Chromium descendant process tree sampled in a separate Node worker every 10 ms via Linux smaps_rollup. RSS sums double-count shared pages; PSS apportions them. Peaks are sampled observations, not memory caps. Node/Vite/synthetic helper memory is excluded. Post-release forced GC is separate from natural release.',transferMethod:'Actual raw WAV uploads and downloads over local binary HTTP; no numeric PCM arrays cross Playwright. This exercises the production encode/stage/read/decode/copy path but does not measure real Tauri IPC.',machine:{os:platform(),kernel:release(),architecture:process.arch,cpu:cpus()[0]?.model,logicalCpus:cpus().length,totalMemoryBytes:totalmem(),node:process.version},commit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),productionDirty:execFileSync('git',['status','--porcelain','--','src'],{cwd:root,encoding:'utf8'}).trim()!=='',productionContentSha256:sourceHash.digest('hex'),profiles:[]};
let browser,sampler;
try{
 await server.listen();const port=server.httpServer.address().port;
 for(const profile of profiles){
  idle();console.error(`Source replay measurement: ${profile.id}`);
  browser=await chromium.launch({headless:true,executablePath:process.env.CRISPAUDIO_CHROME_EXECUTABLE,args:['--no-sandbox','--mute-audio','--disable-dev-shm-usage']});
  report.chromium=browser.version();const page=await browser.newPage();page.setDefaultTimeout(180000);const errors=[];page.on('pageerror',error=>errors.push(String(error)));
  await page.exposeFunction('replayNative',native);
  await page.addInitScript(()=>{
   Object.defineProperty(navigator,'platform',{get:()=> 'MacIntel'});
   Object.defineProperty(navigator,'mediaDevices',{value:{enumerateDevices:async()=>[],getUserMedia:async()=>{throw new Error('Microphone forbidden in replay measurement');},addEventListener(){},removeEventListener(){}}});
   window.__TAURI_INTERNALS__={metadata:{currentWebview:{label:'main'},currentWindow:{label:'main'}},transformCallback:()=>1,convertFileSrc:path=>path,invoke:async(command,args,options)=>{
    if(command==='recording_conversion_write'){const response=await fetch('/source-replay-measurement/write?token='+encodeURIComponent(options.headers['x-conversion-token']),{method:'POST',body:args});if(!response.ok)throw Error(await response.text());return response.json();}
    if(command==='plugin:fs|read_file'){const response=await fetch('/source-replay-measurement/read?path='+encodeURIComponent(args.path));if(!response.ok)throw Error(await response.text());return response.arrayBuffer();}
    return window.replayNative(command,args);
   }};
  });
  await page.goto(`http://127.0.0.1:${port}/source-replay-measurement/`);await page.waitForFunction(()=>window.replayMeasurementReady);
  const cdp=await browser.newBrowserCDPSession(),processInfo=await cdp.send('SystemInfo.getProcessInfo'),pid=processInfo.processInfo.find(process=>process.type==='browser')?.id;assert.ok(pid,'Missing browser process ID');sampler=memorySampler(pid);
  const phases={},before={helperRenders,binaryInputBytes,binaryOutputBytes};
  async function phase(name,action){await page.evaluate(()=>{window.replayHeartbeat=null;});await sampler.start();let result;try{result=await action();}finally{phases[name]={memory:await sampler.end()};}phases[name].result=result;phases[name].heartbeat=await page.evaluate(()=>window.replayHeartbeat??null);idle();return result;}
  await phase('idle',()=>page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,100))));
  await phase('setup',()=>page.evaluate(profile=>window.replayMeasurement.setup(profile),profile));
  const inputDigest=await page.evaluate(()=>window.replayMeasurement.inputDigest());
  await phase('firstReplay',()=>page.evaluate(()=>window.replayMeasurement.replay()));const firstDigest=await page.evaluate(()=>window.replayMeasurement.outputDigest());
  await phase('secondReplay',()=>page.evaluate(()=>window.replayMeasurement.replay()));const secondDigest=await page.evaluate(()=>window.replayMeasurement.outputDigest());assert.deepEqual(secondDigest,firstDigest,'Repeated replay changed PCM');
  await phase('timerCancellation',()=>page.evaluate(()=>window.replayMeasurement.cancel('timer')));
  if(profile.workload==='processors')await phase('workerCancellation',()=>page.evaluate(()=>window.replayMeasurement.cancel('worker')));
  assert.deepEqual(await page.evaluate(()=>window.replayMeasurement.inputDigest()),inputDigest,'Retained original/derivative changed');
  await phase('release',()=>page.evaluate(()=>window.replayMeasurement.release()));
  const pageCdp=await page.context().newCDPSession(page);await phase('afterForcedGc',async()=>{await pageCdp.send('HeapProfiler.collectGarbage');await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,100)));return {forcedGc:true};});
  assert.deepEqual(errors,[]);const row={...profile,phases,helperRenders:helperRenders-before.helperRenders,binaryInputBytes:binaryInputBytes-before.binaryInputBytes,binaryOutputBytes:binaryOutputBytes-before.binaryOutputBytes,outputSha256:firstDigest,repeatIdentical:true,retainedInputIdentical:true,remainingTransactions:conversions.size,remainingHelperFiles:outputs.size};report.profiles.push(row);
  await sampler.close();sampler=undefined;await browser.close();browser=undefined;
  if(output){mkdirSync(dirname(output),{recursive:true});writeFileSync(output,JSON.stringify(report,null,2)+'\n');}
 }
 report.completed=true;report.generatedAt=new Date().toISOString();
 if(output)writeFileSync(output,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report));
}finally{await sampler?.close();await browser?.close();await server.close();rmSync(scratch,{recursive:true,force:true});}
