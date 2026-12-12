// Real SourceEditor, codec worker and offline Web Audio with a synthetic plug-in.
// This qualifies decoded-window and file ownership; it does not run AU/VST3 DSP,
// Tauri/Wry, hardware playback, microphones or an installed application.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,unlinkSync,rmSync,statSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';

const root=resolve(fileURLToPath(new URL('..',import.meta.url))),scratch=mkdtempSync(join(tmpdir(),'crispaudio-source-staging-'));
const modulePath=process.env.CRISPAUDIO_PLAYWRIGHT_MODULE;
assert.ok(modulePath,'Set CRISPAUDIO_PLAYWRIGHT_MODULE to the Playwright index.mjs module');
const {chromium}=await import(pathToFileURL(modulePath).href);
// Serve the same per-icon modules without expanding Lucide's entire catalog in
// a fixture that only uses Source Editor. This changes neither icons nor controls.
const iconExports=new Map();
for(const match of readFileSync(join(root,'node_modules/lucide-react/dist/esm/lucide-react.mjs'),'utf8').matchAll(/export \{([^}]+)\} from '(\.\/icons\/[^']+)';/g))for(const alias of match[1].matchAll(/default as (\w+)/g))iconExports.set(alias[1],`lucide-react/dist/esm/${match[2].slice(2)}`);
const narrowIcons={name:'source-staging-icon-imports',enforce:'pre',transform(code,id){if(!id.startsWith(`${root}/src/`))return;return code.replace(/import\s*\{([^}]+)\}\s*from\s*['"]lucide-react['"]/g,(_whole,names)=>names.split(',').map(item=>{const [name,alias]=item.trim().split(/\s+as\s+/);assert.ok(iconExports.has(name),`Unknown fixture icon ${name}`);return `import {default as ${alias??name}} from '${iconExports.get(name)}';`;}).join('\n'));}};
const entry=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {SourceEditor} from '/src/components/timeline/SourceEditor.tsx';
import {TimelineEngineContext} from '/src/components/timeline/timelineEngineContext.ts';
import {TimelineEngine} from '/src/audio/engine/TimelineEngine.ts';
import {useProjectStore as store} from '/src/stores/projectStore.ts';
import {useUIStore as ui} from '/src/stores/uiStore.ts';
import '/src/i18n/index.ts';
window.store=store;window.ui=ui;
const ctx=new OfflineAudioContext(2,48000,48000);
window.main=new TimelineEngine(ctx,ctx.createGain());
window.uiRoot=createRoot(document.getElementById('fixture'));
window.uiRoot.render(React.createElement(TimelineEngineContext.Provider,{value:{current:window.main}},React.createElement(SourceEditor)));
window.fixtureReady=true;
`;
const fixture={name:'source-staging-fixture',resolveId(id){if(id==='/source-staging-entry.jsx')return '\0source-staging-entry.jsx';},load(id){if(id==='\0source-staging-entry.jsx')return entry;},configureServer(server){server.middlewares.use('/source-staging-fixture',async(_req,res)=>{res.setHeader('content-type','text/html');res.end(await server.transformIndexHtml('/source-staging-fixture','<!doctype html><html><body><div id="fixture"></div><script type="module" src="/source-staging-entry.jsx"></script></body></html>'));});}};
const server=await createServer({root,configFile:false,plugins:[narrowIcons,react(),fixture],cacheDir:join(scratch,'vite-cache'),logLevel:'error',server:{host:'127.0.0.1',port:0,strictPort:false,watch:null},optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','react/jsx-dev-runtime','react-i18next','i18next','i18next-browser-languagedetector','zustand','zustand/middleware','zustand/middleware/immer','zundo']}});
let browser;
const conversions=new Map(),protectedTokens=new Set(),retained=new Set(),outputs=new Set(),renders=[],errors=[],specs=[];
let serial=0,active,hold=false,held=false,release;

function sample(frame,channel){return Math.fround(((frame%257)-128)/256*(channel===0?1:-.5));}
function encodeFloatWav(rate,planes){
 const frames=planes[0].length,channels=planes.length,stride=channels*4,bytes=Buffer.alloc(44+frames*stride);
 bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(3,20);bytes.writeUInt16LE(channels,22);bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*stride,28);bytes.writeUInt16LE(stride,32);bytes.writeUInt16LE(32,34);bytes.write('data',36);bytes.writeUInt32LE(frames*stride,40);
 for(let i=0;i<frames;i++)for(let ch=0;ch<channels;ch++)bytes.writeFloatLE(planes[ch][i],44+i*stride+ch*4);
 return bytes;
}
function readFloatWav(bytes){
 assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.equal(bytes.toString('ascii',8,12),'WAVE');
 let format,data;
 for(let at=12;at+8<=bytes.length;){const id=bytes.toString('ascii',at,at+4),size=bytes.readUInt32LE(at+4),start=at+8;assert.ok(start+size<=bytes.length);if(id==='fmt ')format={code:bytes.readUInt16LE(start),channels:bytes.readUInt16LE(start+2),rate:bytes.readUInt32LE(start+4),bits:bytes.readUInt16LE(start+14)};if(id==='data')data=bytes.subarray(start,start+size);at=start+size+(size&1);}
 assert.ok(format&&data);assert.equal(format.code,3);assert.equal(format.bits,32);const frames=data.length/(format.channels*4);assert.ok(Number.isInteger(frames));
 const planes=Array.from({length:format.channels},(_,ch)=>Float32Array.from({length:frames},(_,i)=>data.readFloatLE((i*format.channels+ch)*4)));
 return {...format,frames,planes};
}
const info={state:'fixture-restored-base',latency:.002,parameters:[{address:'gain',name:'Gain',min:.25,max:4,value:2,unit:''}]};
async function native(command,args){
 if(command==='recording_conversion_begin'){assert.equal(args.fixturePlaying,false,'Arrangement playback must stop before staging');assert.ok(!conversions.has(args.token));conversions.set(args.token,[]);return null;}
 if(command==='recording_conversion_write'){assert.ok(conversions.has(args.token));const path=join(scratch,`owned-${++serial}.wav`);writeFileSync(path,Buffer.from(args.bytes));conversions.get(args.token).push(path);return path;}
 if(command==='recording_conversion_protect'){assert.ok(conversions.has(args.token));protectedTokens.add(args.token);return null;}
 if(command==='recording_conversion_finish'){assert.ok(conversions.has(args.token));for(const path of conversions.get(args.token)){if(args.keep){assert.ok(protectedTokens.has(args.token));retained.add(path);}else unlinkSync(path);}conversions.delete(args.token);protectedTokens.delete(args.token);return null;}
 if(command==='audio_unit_plugin'){
  if(args.operation==='plugin-scan')return {plugins:[{id:'vst3:fixture',name:'Fixture gain',manufacturer:'CrispAudio test fixture',format:'VST3'}],warnings:[]};
  if(args.operation==='plugin-info')return info;
  assert.equal(args.operation,'plugin-render');const request=args.request;
  assert.ok([...conversions.values()].some(paths=>paths.includes(request.path)),'Only transaction-owned decoded PCM can reach the helper');
  assert.notEqual(request.path,active.path);assert.equal(request.offset,0);assert.equal(request.state,info.state);assert.equal(request.bypass,false);
  const input=readFloatWav(readFileSync(request.path));assert.equal(input.rate,active.rate);assert.equal(input.channels,active.channels);assert.equal(input.frames,active.frames);assert.equal(request.duration,input.frames/input.rate);
  let maxInputError=0;for(let ch=0;ch<input.channels;ch++)for(let i=0;i<input.frames;i++)maxInputError=Math.max(maxInputError,Math.abs(input.planes[ch][i]-sample(active.start+i,ch)));
  assert.equal(maxInputError,0,'Staged PCM must equal the decoded visible clip, including samples outside the edit mask');
  const path=join(scratch,`helper-${++serial}.wav`),planes=input.planes.map(plane=>Float32Array.from(plane,v=>v*request.parameters.gain));writeFileSync(path,encodeFloatWav(input.rate,planes));outputs.add(path);renders.push({rate:input.rate,channels:input.channels,frames:input.frames,maxInputError,state:request.state,path,input:request.path,gain:request.parameters.gain});
  if(hold){hold=false;held=true;await new Promise(done=>{release=done;});held=false;}
  return {...info,state:'fixture-transient-history',path,sampleRate:input.rate,frames:input.frames};
 }
 if(command==='plugin:fs|stat'){assert.ok(outputs.has(args.path));return {isFile:true,isDirectory:false,isSymlink:false,size:statSync(args.path).size,mtime:null,atime:null,birthtime:null};}
 if(command==='plugin:fs|read_file'){assert.ok(outputs.has(args.path));return [...readFileSync(args.path)];}
 if(command==='plugin:fs|remove'){assert.ok(outputs.has(args.path),'Cleanup must only remove known helper output');unlinkSync(args.path);outputs.delete(args.path);return null;}
 if(command==='cancel_media_job')return true;
 if(command==='plugin:event|listen')return 1;
 if(command==='fixture_idle')return conversions.size===0&&outputs.size===0;
 if(command==='fixture_held')return held;
 if(command==='relocate_resource_paths')return {};
 throw new Error(`Unexpected fixture command: ${command}`);
}

try{
 await server.listen();const port=server.httpServer.address().port;console.error('Source staging: isolated fixture server ready');
 const lowMemory=process.env.CRISPAUDIO_TEST_LOW_MEMORY==='1';
 browser=await chromium.launch({headless:true,executablePath:process.env.CRISPAUDIO_CHROME_EXECUTABLE,args:['--mute-audio',...(lowMemory?['--no-sandbox','--no-zygote','--single-process','--disable-gpu','--disable-dev-shm-usage','--js-flags=--max-old-space-size=192']:[])]});
 const page=await browser.newPage({viewport:{width:1440,height:1100}});page.setDefaultTimeout(30000);page.on('pageerror',error=>{errors.push(String(error));console.error('Source staging page error:',String(error));});
 await page.exposeFunction('sourceStagingNative',native);
 await page.addInitScript(()=>{
  localStorage.setItem('i18nextLng','en');Object.defineProperty(navigator,'platform',{get:()=> 'MacIntel'});
  class SilentContext extends OfflineAudioContext{constructor(){super(2,48000,48000);}get state(){return 'running';}async resume(){}async close(){}}
  window.AudioContext=SilentContext;window.webkitAudioContext=SilentContext;
  Object.defineProperty(navigator,'mediaDevices',{value:{enumerateDevices:async()=>[],getUserMedia:async()=>{throw new Error('Microphone forbidden in source staging fixture');},addEventListener(){},removeEventListener(){}}});
  window.__TAURI_INTERNALS__={metadata:{currentWebview:{label:'main'},currentWindow:{label:'main'}},transformCallback:()=>1,convertFileSrc:path=>path,invoke:(command,args,options)=>window.sourceStagingNative(command,command==='recording_conversion_write'?{bytes:Array.from(new Uint8Array(args)),token:options.headers['x-conversion-token']}:command==='recording_conversion_begin'?{...args,fixturePlaying:window.store.getState().isPlaying}:args)};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
 });
 await page.goto(`http://127.0.0.1:${port}/source-staging-fixture`);await page.waitForFunction(()=>window.fixtureReady);console.error('Source staging: real SourceEditor loaded');
 const body=page.locator('[data-source-editor]');
 const section=()=>body.locator('details').filter({has:page.locator('summary',{hasText:/^External effects$/})});
 const open=async()=>{await page.waitForFunction(()=>{window.dispatchEvent(new Event('crispaudio-source-editor'));return !!document.querySelector('[data-source-editor]');});};
 const close=()=>page.getByRole('dialog',{name:'Source editor',exact:true}).getByRole('button',{name:'Close panel',exact:true}).click();
 const choose=async()=>{const external=section();await external.locator('summary',{hasText:/^External effects$/}).click();await external.getByRole('button',{name:'Scan plugins',exact:true}).click();await external.getByRole('combobox').selectOption('vst3:fixture');await external.getByRole('button',{name:'Render preview',exact:true}).waitFor();};
 const render=async()=>{await section().getByRole('button',{name:'Render preview',exact:true}).click();try{await body.getByRole('button',{name:'Apply',exact:true}).waitFor();}catch(error){console.error('Source staging preview alerts:',await body.getByRole('alert').allTextContents());throw error;}await page.waitForFunction(()=>window.sourceStagingNative('fixture_idle'));};
 for(const [rate,channels,backed] of [[8000,1,false],[44100,2,true],[48000,1,true],[96000,2,false],[192000,2,true]]){
  active={rate,channels,frames:Math.floor(rate/4),start:Math.floor(rate/8)+1,path:backed?join(scratch,`original-${rate}.wav`):undefined};console.error(`Source staging: ${rate} Hz, ${channels} channel(s)`);
  const originalBytes=encodeFloatWav(32000,[new Float32Array(32000).fill(.875)]);if(active.path)writeFileSync(active.path,originalBytes);
  const originalHash=active.path?createHash('sha256').update(originalBytes).digest('hex'):null,startRender=renders.length,retainedBefore=retained.size;
  await page.evaluate(spec=>{
   const store=window.store,frames=spec.rate,buffer=new AudioBuffer({length:frames,numberOfChannels:spec.channels,sampleRate:spec.rate});for(let ch=0;ch<spec.channels;ch++)for(let i=0;i<frames;i++)buffer.getChannelData(ch)[i]=Math.fround(((i%257)-128)/256*(ch===0?1:-.5));
   const initial=store.getInitialState();store.setState({...initial,project:{...initial.project,id:`staging-${spec.rate}`,sampleRate:spec.rate,tracks:[]}});window.ui.setState({timelineRecording:false});
   store.getState().importAudioSource({id:'source',name:'Decoded source',filePath:spec.path,buffer,sampleRate:spec.rate,channels:spec.channels,duration:1,peaks:{min:new Float32Array([-.5]),max:new Float32Array([.5])}});
   const state=store.getState(),clip=state.project.tracks[0].segments[0];store.setState({project:{...state.project,duration:spec.frames/spec.rate,tracks:state.project.tracks.map(track=>({...track,segments:[{...clip,sourceOffset:spec.start/spec.rate,duration:spec.frames/spec.rate},{...clip,id:'sibling',startTime:1}]}))}});store.getState().selectSegment(clip.id);store.temporal.getState().clear();window.stagingSpec=spec;window.stagingOriginal=buffer;
  },active);
  await open();console.error('Source staging: editor opened');await choose();console.error('Source staging: effect chosen');const ranges=body.locator('details').filter({has:page.locator('summary',{hasText:/^Ranges$/})});await ranges.locator('summary',{hasText:/^Ranges$/}).click();
  for(const [label,value] of [['Start sample 1',7],['End sample 1',active.frames-11]]){const field=ranges.getByRole('spinbutton',{name:label,exact:true});await field.fill(String(value));await field.press('Enter');}
  await body.getByRole('combobox',{name:'Channel',exact:true}).selectOption('0');
  // Use the real TimelineEngine boundary with a running arrangement state. The
  // preview must clear that state before it allocates its helper input.
  await page.evaluate(()=>window.store.getState().setIsPlaying(true));
  await render();assert.equal(await page.evaluate(()=>window.store.getState().isPlaying),false);console.error('Source staging: first preview ready');
  const external=section();await external.locator('summary',{hasText:/^Parameters$/}).click();const gain=external.getByRole('spinbutton',{name:'Gain',exact:true});await gain.fill('3');await gain.press('Enter');assert.equal(await body.getByRole('button',{name:'Apply',exact:true}).count(),0);await render();
  await body.getByRole('button',{name:'Apply',exact:true}).click();await page.waitForFunction(()=>window.store.getState().project.tracks[0].segments[0].sourceId!=='source');await page.waitForFunction(()=>window.sourceStagingNative('fixture_idle'));
  const result=await page.evaluate(()=>{
   const store=window.store,state=store.getState(),spec=window.stagingSpec,clip=state.project.tracks[0].segments[0],source=state.sources.get(clip.sourceId),original=state.sources.get('source');let maxApplyError=0,maxOriginalError=0;
   for(let ch=0;ch<spec.channels;ch++)for(let i=0;i<spec.frames;i++){const expected=window.stagingOriginal.getChannelData(ch)[spec.start+i]*(ch===0&&i>=7&&i<spec.frames-11?3:1);maxApplyError=Math.max(maxApplyError,Math.abs(source.buffer.getChannelData(ch)[i]-expected));}
   for(let ch=0;ch<spec.channels;ch++)for(let i=0;i<original.buffer.length;i++)maxOriginalError=Math.max(maxOriginalError,Math.abs(original.buffer.getChannelData(ch)[i]-Math.fround(((i%257)-128)/256*(ch===0?1:-.5))));
   return {id:source.id,path:source.filePath,rate:source.buffer.sampleRate,frames:source.buffer.length,channels:source.buffer.numberOfChannels,maxApplyError,maxOriginalError,originalIdentity:original.buffer===window.stagingOriginal,undo:store.temporal.getState().pastStates.length,sibling:state.project.tracks[0].segments[1].sourceId,recipe:clip.sourceEdit.operations[0].plugin,ranges:clip.sourceEdit.operations[0].ranges,channel:clip.sourceEdit.operations[0].channel,offset:clip.sourceEdit.offset};
  });
  assert.equal(result.maxApplyError,0);assert.equal(result.maxOriginalError,0);assert.equal(result.originalIdentity,true);assert.equal(result.undo,1);assert.equal(result.sibling,'source');assert.equal(result.rate,rate);assert.equal(result.channels,channels);assert.equal(result.frames,active.frames);assert.equal(result.recipe.state,info.state);assert.equal(result.recipe.parameters.gain,3);assert.deepEqual(result.ranges,[{start:7,end:active.frames-11}]);assert.equal(result.channel,0);assert.equal(result.offset,active.start/rate);assert.equal(retained.size,retainedBefore+1);assert.ok(retained.has(result.path));assert.ok(existsSync(result.path));
  await page.evaluate(()=>window.store.temporal.getState().undo());assert.equal(await page.evaluate(()=>window.store.getState().project.tracks[0].segments[0].sourceId),'source');assert.ok(existsSync(result.path),'Undo must retain the committed derivative');
  await page.evaluate(()=>window.store.temporal.getState().redo());assert.equal(await page.evaluate(()=>window.store.getState().project.tracks[0].segments[0].sourceId),result.id);await close();
  if(active.path)assert.equal(createHash('sha256').update(readFileSync(active.path)).digest('hex'),originalHash);
  for(const render of renders.slice(startRender)){assert.ok(!existsSync(render.path));assert.ok(!existsSync(render.input));}
  specs.push({rate,channels,source:backed?'file path at another rate with different content':'generated PCM',frames:result.frames,inputError:0,applyError:result.maxApplyError,originalError:result.maxOriginalError,maskedChannel:0,mask:{start:7,end:active.frames-11},stableBase:true,oneUndoRedo:true,siblingRetained:true,arrangementStoppedBeforeStage:true});
 }
 // The helper has already produced a real WAV; hold its reply across close.
 await page.evaluate(()=>window.store.temporal.getState().undo());await open();await choose();hold=true;
 await section().getByRole('button',{name:'Render preview',exact:true}).click();await page.waitForFunction(()=>window.sourceStagingNative('fixture_held'));await close();release();await page.waitForFunction(()=>window.sourceStagingNative('fixture_idle'));assert.equal(await body.count(),0);assert.equal(await page.evaluate(()=>window.store.getState().project.tracks[0].segments[0].sourceId),'source');
 assert.deepEqual(errors,[]);assert.equal(conversions.size,0);assert.equal(outputs.size,0);assert.equal(protectedTokens.size,0);assert.ok([...retained].every(path=>existsSync(path)));await page.evaluate(()=>window.uiRoot.unmount());
 console.log(JSON.stringify({scope:'Real SourceEditor, stores, codec worker and offline Web Audio; synthetic plug-in/Tauri IPC with real temporary WAVs; no native DSP, Wry or device acceptance',lowMemoryBrowser:lowMemory,cases:specs,helperRenders:renders.length,lateCloseDiscarded:true,retainedApplyFiles:retained.size,remainingPreviewFiles:outputs.size,remainingTransactions:conversions.size}));
}catch(error){console.error('Source staging failed:',error);throw error;}finally{release?.();console.error('Source staging: closing fixture');await browser?.close();await server.close();rmSync(scratch,{recursive:true,force:true});}
