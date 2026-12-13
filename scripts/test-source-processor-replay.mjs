// Real source replay, Web Audio/restoration workers, store, codec and portable
// reopen. External plug-in and desktop IPC are synthetic; no AU/VST3/Wry/device
// or human listening acceptance is implied.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,unlinkSync,rmSync,statSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createServer} from 'vite';

const root=resolve(fileURLToPath(new URL('..',import.meta.url))),scratch=mkdtempSync(join(tmpdir(),'crispaudio-processor-replay-')),modulePath=process.env.CRISPAUDIO_PLAYWRIGHT_MODULE;
assert.ok(modulePath,'Set CRISPAUDIO_PLAYWRIGHT_MODULE to the Playwright index.mjs module');
const {chromium}=await import(pathToFileURL(modulePath).href);
const fixture={name:'processor-replay-fixture',configureServer(server){server.middlewares.use('/processor-replay-fixture',async(_req,res)=>{res.setHeader('content-type','text/html');res.end(await server.transformIndexHtml('/processor-replay-fixture','<!doctype html><html><body><script type="module" src="/scripts/fixtures/source-processor-replay.mjs"></script></body></html>'));});}};
const server=await createServer({root,configFile:false,plugins:[fixture],cacheDir:join(scratch,'vite-cache'),logLevel:'error',server:{host:'127.0.0.1',port:0,strictPort:false,watch:null},optimizeDeps:{noDiscovery:true,include:['react','i18next','i18next-browser-languagedetector','react-i18next','zustand','zustand/middleware','zustand/middleware/immer','zundo']}});
const conversions=new Map(),protectedTokens=new Set(),retained=new Set(),outputs=new Set(),errors=[],renders=[];let serial=0,expected,browser;
function encodeFloatWav(rate,planes){
 const frames=planes[0].length,channels=planes.length,stride=channels*4,bytes=Buffer.alloc(44+frames*stride);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(3,20);bytes.writeUInt16LE(channels,22);bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*stride,28);bytes.writeUInt16LE(stride,32);bytes.writeUInt16LE(32,34);bytes.write('data',36);bytes.writeUInt32LE(frames*stride,40);for(let i=0;i<frames;i++)for(let ch=0;ch<channels;ch++)bytes.writeFloatLE(planes[ch][i],44+i*stride+ch*4);return bytes;
}
function readFloatWav(bytes){
 assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.equal(bytes.toString('ascii',8,12),'WAVE');let format,data;
 for(let at=12;at+8<=bytes.length;){const id=bytes.toString('ascii',at,at+4),size=bytes.readUInt32LE(at+4),start=at+8;assert.ok(start+size<=bytes.length);if(id==='fmt ')format={code:bytes.readUInt16LE(start),channels:bytes.readUInt16LE(start+2),rate:bytes.readUInt32LE(start+4),bits:bytes.readUInt16LE(start+14)};if(id==='data')data=bytes.subarray(start,start+size);at=start+size+(size&1);}
 assert.ok(format&&data);assert.equal(format.code,3);assert.equal(format.bits,32);const frames=data.length/(format.channels*4);assert.ok(Number.isInteger(frames));return {...format,frames,planes:Array.from({length:format.channels},(_,ch)=>Float32Array.from({length:frames},(_,i)=>data.readFloatLE((i*format.channels+ch)*4)))};
}
async function native(command,args){
 if(command==='fixture_expect'){expected=args;return null;}
 if(command==='fixture_stats')return {transactions:conversions.size,outputs:outputs.size,retained:retained.size,renders:renders.length};
 if(command==='recording_conversion_begin'){assert.ok(!conversions.has(args.token));conversions.set(args.token,[]);return null;}
 if(command==='recording_conversion_write'){assert.ok(conversions.has(args.token));const path=join(scratch,`owned-${++serial}.wav`);writeFileSync(path,Buffer.from(args.bytes));conversions.get(args.token).push(path);return path;}
 if(command==='recording_conversion_protect'){assert.ok(conversions.has(args.token));protectedTokens.add(args.token);return null;}
 if(command==='recording_conversion_finish'){assert.ok(conversions.has(args.token));for(const path of conversions.get(args.token)){if(args.keep){assert.ok(protectedTokens.has(args.token));retained.add(path);}else unlinkSync(path);}conversions.delete(args.token);protectedTokens.delete(args.token);return null;}
 if(command==='audio_unit_plugin'){
  assert.equal(args.operation,'plugin-render');const request=args.request;assert.ok([...conversions.values()].some(paths=>paths.includes(request.path)),'Helper input must be transaction-owned');assert.equal(request.offset,0);assert.equal(request.state,'saved-base');assert.equal(request.bypass,false);const input=readFloatWav(readFileSync(request.path));assert.equal(input.rate,expected.rate);assert.equal(input.channels,expected.planes.length);assert.equal(input.frames,expected.planes[0].length);assert.equal(request.duration,input.frames/input.rate);
  let maxInputError=0;for(let ch=0;ch<input.channels;ch++)for(let i=0;i<input.frames;i++)maxInputError=Math.max(maxInputError,Math.abs(input.planes[ch][i]-expected.planes[ch][i]));assert.ok(maxInputError<3e-6,`Helper input lost upstream processing/history (${maxInputError})`);
  const plain=request.id==='vst3:plain-gain',planes=input.planes.map(plane=>Float32Array.from(plane,(v,i)=>v*request.parameters.gain+(!plain&&i?plane[i-1]*.125:0))),path=join(scratch,`helper-${++serial}.wav`);writeFileSync(path,encodeFloatWav(input.rate,planes));outputs.add(path);renders.push({rate:input.rate,channels:input.channels,frames:input.frames,maxInputError,state:request.state,input:request.path,path});return {path,sampleRate:input.rate,frames:input.frames,latency:.002,state:'transient-history'};
 }
 if(command==='plugin:fs|stat'){assert.ok(outputs.has(args.path));return {isFile:true,isDirectory:false,isSymlink:false,size:statSync(args.path).size,mtime:null,atime:null,birthtime:null};}
 if(command==='plugin:fs|read_file'){assert.ok(outputs.has(args.path));return [...readFileSync(args.path)];}
 if(command==='plugin:fs|remove'){assert.ok(outputs.has(args.path));unlinkSync(args.path);outputs.delete(args.path);return null;}
 if(command==='cancel_media_job')return true;
 if(command==='plugin:event|listen')return 1;
 if(command==='relocate_resource_paths')return {};
 throw new Error(`Unexpected fixture command: ${command}`);
}
try{
 await server.listen();const port=server.httpServer.address().port,lowMemory=process.env.CRISPAUDIO_TEST_LOW_MEMORY==='1';
 browser=await chromium.launch({headless:true,executablePath:process.env.CRISPAUDIO_CHROME_EXECUTABLE,args:['--mute-audio',...(lowMemory?['--no-sandbox','--no-zygote','--single-process','--disable-gpu','--disable-dev-shm-usage','--js-flags=--max-old-space-size=192']:[])]});
 const page=await browser.newPage();page.setDefaultTimeout(30000);page.on('pageerror',error=>errors.push(String(error)));await page.exposeFunction('processorNative',native);
 await page.addInitScript(()=>{
  localStorage.setItem('i18nextLng','en');Object.defineProperty(navigator,'platform',{get:()=> 'MacIntel'});
  Object.defineProperty(navigator,'mediaDevices',{value:{enumerateDevices:async()=>[],getUserMedia:async()=>{throw new Error('Microphone forbidden in source replay fixture');},addEventListener(){},removeEventListener(){}}});
  window.__TAURI_INTERNALS__={metadata:{currentWebview:{label:'main'},currentWindow:{label:'main'}},transformCallback:()=>1,convertFileSrc:path=>path,invoke:(command,args,options)=>window.processorNative(command,command==='recording_conversion_write'?{bytes:Array.from(new Uint8Array(args)),token:options.headers['x-conversion-token']}:args)};window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
 });
 await page.goto(`http://127.0.0.1:${port}/processor-replay-fixture`);await page.waitForFunction(()=>window.fixtureReady);console.error('Processor replay: real modules loaded');
 const cases=await page.evaluate(()=>window.processorCases());console.error('Processor replay: four rate/channel histories, Apply/Undo and reopen passed');
 const declipping=await page.evaluate(()=>window.processorDeclipping()),cancellation=await page.evaluate(()=>window.processorCancellation());
 assert.deepEqual(errors,[]);assert.equal(conversions.size,0);assert.equal(outputs.size,0);assert.equal(protectedTokens.size,0);assert.equal(retained.size,4);assert.ok([...retained].every(path=>existsSync(path)));assert.ok(renders.every(render=>!existsSync(render.input)&&!existsSync(render.path)));
 console.log(JSON.stringify({scope:'Real source replay, Web Audio graphs, restoration/codec workers, project store and portable reopen; synthetic plug-in/Tauri IPC with actual WAV files; no React UI, native DSP, Wry or device acceptance',browserVersion:browser.version(),cases,declipping,cancellation,helperRenders:renders.length,maxHelperInputError:Math.max(...renders.map(render=>render.maxInputError)),retainedApplyFiles:retained.size,remainingPreviewFiles:outputs.size,remainingTransactions:conversions.size}));
}finally{await browser?.close();await server.close();rmSync(scratch,{recursive:true,force:true});}
