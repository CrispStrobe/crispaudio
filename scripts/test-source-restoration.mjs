import assert from 'node:assert/strict';
// Real Source Editor, restoration/codec workers and Web Audio. Desktop file
// transactions are a fixture bridge using real temporary WAVs; no native, device
// or listening acceptance is implied. Serve with an isolated Vite cache.
import {mkdtempSync,writeFileSync,readFileSync,unlinkSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(pathToFileURL(process.env.CRISPAUDIO_PLAYWRIGHT_MODULE).href),root=mkdtempSync(join(tmpdir(),'crispaudio-restoration-')),files=[];
const conversions=new Map(),protectedTokens=new Set(),retained=new Set(),ownership=[];let serial=0,holdWrite=false,heldWrite,releaseWrite;
const browser=await chromium.launch({headless:true,executablePath:process.env.CRISPAUDIO_CHROME_EXECUTABLE,args:['--mute-audio','--disable-dev-shm-usage']});
try{
 const page=await browser.newPage({viewport:{width:1280,height:1000}}),errors=[];page.setDefaultTimeout(20000);page.on('pageerror',error=>{errors.push(error.stack??String(error));console.error('Restoration page error:',String(error));});page.on('crash',()=>console.error('Restoration browser target crashed'));
 await page.exposeFunction('restorationNative',async(command,args)=>{
  if(command==='recording_conversion_begin'){assert.ok(!conversions.has(args.token));conversions.set(args.token,[]);ownership.push({event:'begin',token:args.token});return null;}
  if(command==='recording_conversion_write'){
   assert.ok(conversions.has(args.token));assert.ok(!protectedTokens.has(args.token));const path=join(root,`edit-${++serial}.wav`);assert.equal(typeof args.bytesBase64,'string');writeFileSync(path,Buffer.from(args.bytesBase64,'base64'));files.push(path);conversions.get(args.token).push(path);ownership.push({event:'write',token:args.token,path});
   if(holdWrite){holdWrite=false;heldWrite={token:args.token,path};await new Promise(done=>{releaseWrite=done;});heldWrite=undefined;}
   return path;
  }
  if(command==='recording_conversion_protect'){assert.ok(conversions.has(args.token));assert.equal(conversions.get(args.token).length,1);protectedTokens.add(args.token);ownership.push({event:'protect',token:args.token});return null;}
  if(command==='recording_conversion_finish'){
   assert.ok(conversions.has(args.token));assert.equal(typeof args.keep,'boolean');
   for(const path of conversions.get(args.token)){
    assert.ok(existsSync(path));
    if(args.keep){assert.ok(protectedTokens.has(args.token));assert.ok(args.fixturePublishedPaths.includes(path),'Published source must reference the protected WAV');assert.equal(args.fixtureUndo,1);retained.add(path);}
    else{assert.ok(!args.fixturePublishedPaths.includes(path),'Rollback must not remove published media');assert.ok(!retained.has(path));unlinkSync(path);}
   }
   ownership.push({event:args.keep?'publish':'rollback',token:args.token});conversions.delete(args.token);protectedTokens.delete(args.token);return null;
  }
  if(command==='fixture_idle')return conversions.size===0&&protectedTokens.size===0;
  if(command==='fixture_held_write')return !!heldWrite;
  if(command==='persist_recording')throw new Error('Source Apply must use owned conversion transactions');
  if(command==='plugin:fs|read_file'){assert.ok(resolve(args.path).startsWith(root+sep));assert.ok(retained.has(args.path),'Linked reopen must read retained owned files');return readFileSync(args.path).toString('base64');}
  if(command==='desktop_media_available')return false;if(command==='take_opened_files')return [];if(command==='plugin:event|listen')return 1;return undefined;
 });
 await page.addInitScript(()=>{
  localStorage.setItem('i18nextLng','en');
  window.__TAURI_INTERNALS__={metadata:{currentWebview:{label:'main'},currentWindow:{label:'main'}},transformCallback:()=>1,convertFileSrc:path=>path,invoke:(command,args,options)=>{
   // The Playwright binding is JSON, unlike native binary IPC. Preserve exact
   // bytes through base64 instead of materializing a million JSON number nodes.
   if(command==='recording_conversion_write'){const bytes=new Uint8Array(args);let binary='';for(let first=0;first<bytes.length;first+=8192)binary+=String.fromCharCode(...bytes.subarray(first,first+8192));args={bytesBase64:btoa(binary),token:options.headers['x-conversion-token']};}
   if(command==='plugin:fs|read_file')return window.restorationNative(command,args).then(encoded=>{const binary=atob(encoded),bytes=new Uint8Array(binary.length);for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i);return bytes;});
   if(command==='recording_conversion_finish'){const store=window.restorationTest.store;args={...args,fixturePublishedPaths:[...store.getState().sources.values()].map(source=>source.filePath).filter(Boolean),fixtureUndo:store.temporal.getState().pastStates.length};}
   return window.restorationNative(command,args);
  }};window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
 });
 await page.goto(process.env.CRISPAUDIO_TEST_URL||'http://127.0.0.1:5197');await page.waitForLoadState('networkidle');console.error('Restoration UI: application loaded');
 await page.evaluate(()=>{
  const RealWorker=window.Worker;window.restorationWorkers=[];
  window.Worker=class extends RealWorker{
   constructor(...args){
    const restoration=String(args[0]).includes('sourceRestoration'),observe=restoration&&window.observeActiveRestorationCancellation;
    if(observe)window.observeActiveRestorationCancellation=false;
    // The test-only listener acknowledges actual worker message delivery before
    // invoking the unchanged production onmessage DSP. It never pauses DSP.
    const wrapper=observe?URL.createObjectURL(new Blob([`self.addEventListener('message',()=>self.postMessage({__restorationFixture:'started'}));await import(${JSON.stringify(String(args[0]))});self.postMessage({__restorationFixture:'ready'});`],{type:'text/javascript'})):undefined;
    super(wrapper??args[0],args[1]);window.restorationWorkers.push(this);this.ended=false;this.restoration=restoration;this.observed=!!observe;this.ready=!observe;this.wrapper=wrapper;this.posted=false;this.started=false;this.reportReceived=false;this.successReceived=false;
    this.addEventListener('message',event=>{
     if(event.data?.__restorationFixture){
      event.stopImmediatePropagation();
      if(event.data.__restorationFixture==='ready'){this.ready=true;const pending=this.pendingRequest;this.pendingRequest=undefined;if(pending&&!this.ended)this.dispatch(pending);}
      if(event.data.__restorationFixture==='started'){
       this.started=true;const cancel=[...document.querySelectorAll('[data-source-restoration] button')].find(button=>button.textContent==='Cancel');
       if(!cancel)throw new Error('Active worker cancellation control is missing');this.cancelClicked=true;cancel.click();
      }
     }else{this.reportReceived=true;this.successReceived=!!event.data&&Array.isArray(event.data.channels)&&!('error' in event.data);}
    });
   }
   dispatch(args){super.postMessage(...args);this.posted=true;this.inputDetached=this.restoration&&args[0].channels.every(plane=>plane.byteLength===0);}
   postMessage(...args){
    if(this.restoration&&window.deferRestoration){window.deferRestoration=false;this.deferred=true;this.pendingRequest=args;return;}
    if(!this.ready){this.pendingRequest=args;return;}
    this.dispatch(args);
   }
   releaseDeferred(){const pending=this.pendingRequest;this.pendingRequest=undefined;if(pending&&!this.ended)this.dispatch(pending);}
   terminate(){this.pendingRequest=undefined;this.ended=true;if(this.wrapper)URL.revokeObjectURL(this.wrapper);return super.terminate();}
  };
  // Hold one real cooperative-copy checkpoint so UI cancellation can be checked
  // before worker construction, independently from the active-worker case.
  window.armRestorationCopyGate=()=>{
   const now=performance.now,timeout=window.setTimeout;let ticks=0;const gate=window.restorationCopyGate={held:false,released:false};
   performance.now=function(){const value=now.call(performance);return new Error().stack.includes('/src/lib/sourceReplayPcm.ts')?value+(++ticks)*10:value;};
   window.setTimeout=function(callback,delay,...args){
    if(delay===0&&new Error().stack.includes('/src/lib/sourceReplayPcm.ts')){
     performance.now=now;window.setTimeout=timeout;gate.held=true;gate.release=()=>{gate.released=true;timeout.call(window,callback,0,...args);};return 0;
    }
    return timeout.call(window,callback,delay,...args);
   };
  };
 });
 const nativeIdle=()=>page.waitForFunction(()=>window.restorationNative('fixture_idle'));
 async function seed(kind,seconds=3){await page.evaluate(async({kind,seconds})=>{const {useProjectStore:store}=await import('/src/stores/projectStore.ts'),{useUIStore:ui}=await import('/src/stores/uiStore.ts'),{computeWaveformPeaks}=await import('/src/audio/utils/audioBufferUtils.ts'),length=Math.round(48000*seconds),buffer=new AudioBuffer({numberOfChannels:2,length,sampleRate:48000}),clean=new Float32Array(length);
  for(let i=0;i<length;i++){const time=i/48000;clean[i]=(kind==='declip'?.8:kind==='hot'?1.4:.3)*Math.sin(2*Math.PI*997*time);buffer.getChannelData(0)[i]=kind==='dehum'?clean[i]+.1*Math.sin(2*Math.PI*50*time)+.08*Math.sin(2*Math.PI*100*time):kind==='spectral'?.2*Math.sin(2*Math.PI*500*time)+.2*Math.sin(2*Math.PI*2000*time):Math.max(kind==='hot'?-1:-.5,Math.min(kind==='hot'?1:.5,clean[i]));buffer.getChannelData(1)[i]=.1*Math.sin(2*Math.PI*1601*time);}
  store.getState().loadProjectState({...store.getInitialState().project,sampleRate:48000,tracks:[]},new Map());store.getState().importAudioSource({id:'raw',name:'Restoration fixture',buffer,duration:seconds,sampleRate:48000,channels:2,peaks:computeWaveformPeaks(buffer.getChannelData(0),800)});store.getState().selectSegment(store.getState().project.tracks[0].segments[0].id);store.temporal.getState().clear();window.restorationTest={store,ui,clean,original:store.getState().sources.get('raw'),snapshot:store.getState().project,originalPcm:Array.from({length:buffer.numberOfChannels},(_,ch)=>buffer.getChannelData(ch).slice())};},{kind,seconds});}
 const open=()=>page.waitForFunction(async()=>{const {runTimelineTool}=await import('/src/hooks/useTimelineTool.ts');await runTimelineTool('source-editor');return !!document.querySelector('[data-source-editor]');});
 const body=page.locator('[data-source-editor]'),panel=body.locator('[data-source-restoration]');const fill=async(name,value)=>{const input=body.getByRole('spinbutton',{name,exact:true});await input.fill(String(value));await input.press('Enter');};
 const results=[];
 for(const kind of ['dehum','spectral','declip']){
  console.error(`Restoration UI: ${kind}`);
  await seed(kind);await open();await body.getByRole('combobox',{name:'Channel',exact:true}).selectOption('0');await body.getByText('Ranges',{exact:true}).click();await fill('Start sample 1',24000);await fill('End sample 1',120000);await panel.locator(':scope > summary').click();await panel.getByRole('combobox',{name:'Restoration tool',exact:true}).selectOption(kind);
  if(kind==='spectral'){
   const plot=panel.getByRole('img',{name:'Frequency selection'});await plot.scrollIntoViewIfNeeded();const r=await plot.boundingBox();const visibleSpectrum=await plot.evaluate(canvas=>{const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;let count=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]>150&&pixels[i+1]>80)count++;return count;});assert.ok(visibleSpectrum>100,'spectrogram must show the source tones');await page.mouse.move(r.x+r.width/2,r.y+r.height*(1-Math.log1p(2600/100)/Math.log1p(24000/100)));await page.mouse.down();await page.mouse.move(r.x+r.width/2,r.y+r.height*(1-Math.log1p(1400/100)/Math.log1p(24000/100)),{steps:3});await page.mouse.up();assert.ok(await panel.locator('[data-spectral-band]').count());assert.ok(Math.abs(Number(await panel.getByRole('spinbutton',{name:'Low (Hz)',exact:true}).inputValue())-1400)<3,JSON.stringify({low:await panel.getByRole('spinbutton',{name:'Low (Hz)',exact:true}).inputValue(),high:await panel.getByRole('spinbutton',{name:'High (Hz)',exact:true}).inputValue(),r}));assert.ok(Math.abs(Number(await panel.getByRole('spinbutton',{name:'High (Hz)',exact:true}).inputValue())-2600)<3);assert.ok(await panel.getByText('Log frequency',{exact:false}).count());await fill('Low (Hz)',1800);await fill('High (Hz)',2200);
  }
  if(kind==='declip')await fill('Clip level (%)',50);
  await body.getByRole('checkbox',{name:'Loop',exact:true}).check();await body.getByRole('button',{name:'Audition selection',exact:true}).click();await body.getByRole('button',{name:'Stop audition',exact:true}).waitFor();await panel.getByRole('button',{name:'Prepare restoration',exact:true}).click();await body.getByRole('button',{name:'Apply',exact:true}).waitFor();assert.equal(await body.getByRole('button',{name:'Stop audition',exact:true}).count(),1);assert.equal(await page.evaluate(()=>window.restorationTest.store.getState().project===window.restorationTest.snapshot),true);
  await body.getByRole('button',{name:'Original',exact:true}).click();await body.getByRole('button',{name:'Preview',exact:true}).click();await body.getByRole('button',{name:'Apply',exact:true}).click();await page.waitForFunction(kind=>window.restorationTest.store.getState().project.tracks[0].segments[0].sourceEdit?.operations.at(-1).type===kind,kind);await nativeIdle();
  const result=await page.evaluate(kind=>{const h=window.restorationTest,state=h.store.getState(),clip=state.project.tracks[0].segments[0],source=state.sources.get(clip.sourceId),pcm=source.buffer.getChannelData(0),original=h.original.buffer.getChannelData(0),a=(data,hz)=>{let re=0,im=0;for(let i=48000;i<96000;i++){re+=data[i]*Math.cos(2*Math.PI*hz*i/48000);im+=data[i]*Math.sin(2*Math.PI*hz*i/48000);}return 2*Math.hypot(re,im)/48000;};let before=0,after=0,unclipped=true,outside=true;for(let i=0;i<pcm.length;i++){if(i>=24000&&i<120000){before+=(original[i]-h.clean[i])**2;after+=(pcm[i]-h.clean[i])**2;if(Math.abs(original[i])<.5&&pcm[i]!==original[i])unclipped=false;}else if(pcm[i]!==original[i])outside=false;}return{kind,hum50Db:20*Math.log10(a(pcm,50)/a(original,50)),hum100Db:20*Math.log10(a(pcm,100)/a(original,100)),wanted997:a(pcm,997),wanted500:a(pcm,500),band2000Db:20*Math.log10(a(pcm,2000)/a(original,2000)),declipImprovementDb:10*Math.log10(before/after),unclipped,outside,rightUnchanged:source.buffer.getChannelData(1).every((v,i)=>v===h.original.buffer.getChannelData(1)[i]),originalRetained:state.sources.get('raw')===h.original,undo:h.store.temporal.getState().pastStates.length,parameters:clip.sourceEdit.operations.at(-1).parameters,path:source.filePath};},kind);
  assert.equal(result.outside,true);assert.equal(result.rightUnchanged,true);assert.equal(result.originalRetained,true);assert.equal(result.undo,1);assert.equal(readFileSync(result.path).readUInt16LE(20),3);
  if(kind==='dehum'){assert.ok(result.hum50Db< -35);assert.ok(result.hum100Db< -35);assert.ok(Math.abs(result.wanted997-.3)<.001);}if(kind==='spectral'){assert.ok(Math.abs(result.band2000Db+18)<.1);assert.ok(Math.abs(result.wanted500-.2)<.001);}if(kind==='declip'){assert.ok(result.declipImprovementDb>8);assert.equal(result.unclipped,true);assert.ok(Math.abs(result.parameters.ceiling-20*Math.log10(.5))<1e-10);}
  const reopened=await page.evaluate(async()=>{const {serializeProject,deserializeProject}=await import('/src/lib/projectFile.ts'),{TimelineEngine}=await import('/src/audio/engine/TimelineEngine.ts'),state=window.restorationTest.store.getState(),context=new OfflineAudioContext(2,1,48000),loaded=await deserializeProject(serializeProject(state.project,state.sources,'linked'),context),clip=loaded.project.tracks[0].segments[0],source=loaded.sources.get(clip.sourceId),engine=new TimelineEngine(context);engine.setSources(loaded.sources);const output=await engine.renderToBuffer(loaded.project);return{samePcm:source.buffer.getChannelData(0).every((v,i)=>v===state.sources.get(clip.sourceId).buffer.getChannelData(0)[i]),frames:output.length,parameters:clip.sourceEdit.operations.at(-1).parameters};});assert.equal(reopened.samePcm,true);assert.equal(reopened.frames,144000);assert.deepEqual(reopened.parameters,result.parameters);result.reopened=true;delete result.path;results.push(result);
  await page.getByRole('button',{name:'Close panel',exact:true}).click();await page.evaluate(()=>window.restorationTest.store.temporal.getState().undo());assert.equal(await page.evaluate(()=>window.restorationTest.store.getState().project.tracks[0].segments[0].sourceId),'raw');await page.evaluate(()=>window.restorationTest.store.temporal.getState().redo());
 }
 console.error('Restoration UI: monitor headroom');await seed('hot');await open();await panel.locator(':scope > summary').click();await panel.getByRole('combobox',{name:'Restoration tool',exact:true}).selectOption('declip');await panel.getByRole('button',{name:'Prepare restoration',exact:true}).click();await body.getByRole('button',{name:'Apply',exact:true}).waitFor();await panel.getByText('Audition',{exact:true}).click();const monitor=panel.getByRole('spinbutton',{name:'Audition level',exact:true});const automaticLevel=Number(await monitor.inputValue());assert.ok(automaticLevel< -2);await monitor.fill('-12');await monitor.press('Enter');await body.getByRole('button',{name:'Audition selection',exact:true}).click();await body.getByRole('button',{name:'Stop audition',exact:true}).waitFor();await body.getByRole('button',{name:'Original',exact:true}).click();assert.equal(Number(await monitor.inputValue()),-12);assert.equal(await page.evaluate(()=>window.restorationTest.store.temporal.getState().pastStates.length),0);await body.getByRole('button',{name:'Apply',exact:true}).click();await page.waitForFunction(()=>!!window.restorationTest.store.getState().project.tracks[0].segments[0].sourceEdit);await nativeIdle();const savedHotPeak=await page.evaluate(()=>{const s=window.restorationTest.store.getState(),source=s.sources.get(s.project.tracks[0].segments[0].sourceId);let peak=0;for(const value of source.buffer.getChannelData(0))peak=Math.max(peak,Math.abs(value));return peak;});assert.ok(savedHotPeak>1.2);await body.getByRole('button',{name:'Audition selection',exact:true}).click();await body.getByRole('button',{name:'Stop audition',exact:true}).waitFor();await panel.locator(':scope > summary').click();await panel.getByText('Audition',{exact:true}).click();const reopenedLevel=Number(await monitor.inputValue());assert.ok(reopenedLevel< -2);await page.getByRole('button',{name:'Close panel',exact:true}).click();
 // Hold one worker dispatch to prove a newer synchronous preview wins, then
 // release its real computation and require the obsolete result to be discarded.
 console.error('Restoration UI: stale result suppression');await seed('spectral');await open();await panel.locator(':scope > summary').click();await panel.getByRole('combobox',{name:'Restoration tool',exact:true}).selectOption('spectral');await page.evaluate(()=>window.deferRestoration=true);await panel.getByRole('button',{name:'Prepare restoration',exact:true}).click();
 await page.waitForFunction(()=>window.restorationWorkers.some(worker=>worker.restoration&&worker.deferred&&!worker.ended));
 await body.getByText('Cleanup',{exact:true}).click();await body.getByRole('button',{name:'Normalize',exact:true}).click();await page.evaluate(()=>{window.supersededRestorationWorker=window.restorationWorkers.find(worker=>worker.restoration&&worker.deferred&&!worker.ended);window.supersededRestorationWorker.releaseDeferred();});
 await page.waitForFunction(()=>window.restorationWorkers.filter(worker=>worker.restoration).every(worker=>worker.ended));const supersession=await page.evaluate(()=>{const worker=window.supersededRestorationWorker;return {posted:worker.posted,inputDetached:worker.inputDetached,reportReceived:worker.reportReceived,successReceived:worker.successReceived,ended:worker.ended};});assert.deepEqual(supersession,{posted:true,inputDetached:true,reportReceived:true,successReceived:true,ended:true});assert.equal(await body.locator('[data-source-operation]').textContent(),'Normalize');assert.equal(await page.evaluate(()=>window.restorationTest.store.temporal.getState().pastStates.length),0);await page.getByRole('button',{name:'Close panel',exact:true}).click();
 // A late successful write reply after closing the editor must roll back only
 // its unpublished file. Previously published files stay retained for Undo.
 console.error('Restoration UI: late write rollback');await seed('dehum');await open();await panel.locator(':scope > summary').click();await panel.getByRole('button',{name:'Prepare restoration',exact:true}).click();await body.getByRole('button',{name:'Apply',exact:true}).waitFor();
 const retainedBeforeRollback=retained.size;holdWrite=true;await body.getByRole('button',{name:'Apply',exact:true}).click();await page.waitForFunction(()=>window.restorationNative('fixture_held_write'));const rollbackPath=heldWrite.path;assert.ok(existsSync(rollbackPath));
 await page.getByRole('button',{name:'Close panel',exact:true}).click();releaseWrite();await nativeIdle();assert.equal(existsSync(rollbackPath),false);assert.equal(retained.size,retainedBeforeRollback);assert.ok([...retained].every(path=>existsSync(path)));
 assert.equal(await page.evaluate(()=>window.restorationTest.store.getState().project===window.restorationTest.snapshot&&window.restorationTest.store.temporal.getState().pastStates.length===0),true);
 // The first Cancel is deliberately inside a held source-copy checkpoint: no
 // restoration worker may exist or receive transferred input for this request.
 console.error('Restoration UI: pre-worker cancellation');await seed('spectral',25);await open();await panel.locator(':scope > summary').click();await panel.getByRole('combobox',{name:'Restoration tool',exact:true}).selectOption('spectral');
 const beforeCopyWorkers=await page.evaluate(()=>window.restorationWorkers.filter(worker=>worker.restoration).length),beforeCancelFiles=files.length;
 await page.evaluate(()=>window.armRestorationCopyGate());await panel.getByRole('button',{name:'Prepare restoration',exact:true}).click();await page.waitForFunction(()=>window.restorationCopyGate.held);
 assert.equal(await page.evaluate(()=>window.restorationWorkers.filter(worker=>worker.restoration).length),beforeCopyWorkers);await panel.getByRole('button',{name:'Cancel',exact:true}).click();await page.evaluate(()=>window.restorationCopyGate.release());
 await panel.getByRole('button',{name:'Cancel',exact:true}).waitFor({state:'detached'});assert.equal(await body.getByRole('button',{name:'Apply',exact:true}).count(),0);assert.equal(await page.evaluate(()=>window.restorationWorkers.filter(worker=>worker.restoration).length),beforeCopyWorkers);assert.equal(files.length,beforeCancelFiles);
 // The second request reaches a real module worker. Its start acknowledgement
 // clicks the same Cancel control before any result; no dispatch or DSP is held.
 // This proves delivery/termination, not the exact worker instruction at stop.
 console.error('Restoration UI: active request cancellation');await page.evaluate(()=>window.observeActiveRestorationCancellation=true);await panel.getByRole('button',{name:'Prepare restoration',exact:true}).click();
 await page.waitForFunction(()=>window.restorationWorkers.some(worker=>worker.observed&&worker.started&&worker.ended));await panel.getByRole('button',{name:'Cancel',exact:true}).waitFor({state:'detached'});
 const activeCancellation=await page.evaluate(()=>{const worker=window.restorationWorkers.find(worker=>worker.observed);return {posted:worker.posted,inputDetached:worker.inputDetached,started:worker.started,cancelClicked:worker.cancelClicked,ended:worker.ended,reportReceived:worker.reportReceived};});
 assert.deepEqual(activeCancellation,{posted:true,inputDetached:true,started:true,cancelClicked:true,ended:true,reportReceived:false});assert.equal(await body.getByRole('button',{name:'Apply',exact:true}).count(),0);assert.equal(files.length,beforeCancelFiles);await nativeIdle();
 assert.equal(await page.evaluate(()=>{const h=window.restorationTest,state=h.store.getState();return state.project===h.snapshot&&state.sources.get('raw')===h.original&&h.store.temporal.getState().pastStates.length===0&&h.originalPcm.every((plane,ch)=>plane.every((value,i)=>Object.is(value,h.original.buffer.getChannelData(ch)[i])));}),true);
 // German compact controls and frequency band selection remain accessible at phone width.
 console.error('Restoration UI: German phone controls');await page.setViewportSize({width:390,height:844});await page.evaluate(async()=>{const {default:i18n}=await import('/src/i18n/index.ts');await i18n.changeLanguage('de');});await page.waitForTimeout(200);await panel.scrollIntoViewIfNeeded();
 const touchPlot=panel.getByRole('img',{name:'Frequenzauswahl'});await touchPlot.scrollIntoViewIfNeeded();const tr=await touchPlot.boundingBox(),cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true});
 const lowField=panel.getByRole('spinbutton',{name:'Untergrenze (Hz)',exact:true}),highField=panel.getByRole('spinbutton',{name:'Obergrenze (Hz)',exact:true}),previousBand=[await lowField.inputValue(),await highField.inputValue()];
 const point=hz=>({x:tr.x+tr.width/2,y:tr.y+tr.height*(1-Math.log1p(hz/100)/Math.log1p(24000/100))});
 await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(2500)]});await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(1000)]});await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});assert.deepEqual([await lowField.inputValue(),await highField.inputValue()],previousBand);
 await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(2500)]});await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(1000)]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});assert.ok(Math.abs(Number(await lowField.inputValue())-1000)<5);assert.ok(Math.abs(Number(await highField.inputValue())-2500)<5);await cdp.detach();
 const small=await body.evaluate(el=>({width:el.clientWidth,overflow:el.scrollWidth>el.clientWidth}));assert.equal(small.overflow,false);await page.screenshot({path:'/tmp/crispaudio-restoration-de-390.png'});assert.deepEqual(errors,[]);assert.equal(conversions.size,0);assert.equal(protectedTokens.size,0);assert.equal(retained.size,4);assert.ok([...retained].every(path=>existsSync(path)));assert.equal(ownership.filter(event=>event.event==='publish').length,4);assert.equal(ownership.filter(event=>event.event==='rollback').length,1);console.log(JSON.stringify({results,headroom:{automaticLevel,savedHotPeak,reopenedLevel,manualLevelSharedByAB:true},supersededPreviewDiscarded:true,supersession,supersessionTiming:'one dispatch held by browser fixture, then real result released',cancelledBeforeWorker:true,copyCancellationTiming:'one cooperative copy checkpoint held by browser fixture',cancelledRealWorker:true,activeCancellation,lateWriteRolledBack:true,retainedApplyFiles:retained.size,remainingTransactions:conversions.size,logBandMouseAndTouch:true,touchCancelRestoresBand:true,workersReleased:await page.evaluate(()=>window.restorationWorkers.filter(worker=>worker.restoration).every(worker=>worker.ended)),german390:small,persistence:'owned conversion transactions and real temporary Float32 WAVs through fixture bridge',physicalAudio:false}));
}finally{releaseWrite?.();await browser.close();rmSync(root,{recursive:true,force:true});}
