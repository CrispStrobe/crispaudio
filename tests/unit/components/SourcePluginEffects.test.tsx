import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {SourcePluginEffects} from '../../../src/components/timeline/SourcePluginEffects';
import {useProjectStore} from '../../../src/stores/projectStore';
import {useUIStore} from '../../../src/stores/uiStore';
import type {AudioSource,AudioSegment,PluginRecipe,NativeEffect} from '../../../src/types/audio';
const mocks=vi.hoisted(()=>({job:vi.fn(),preview:vi.fn(),invoke:vi.fn()}));
vi.mock('../../../src/lib/mediaJob',()=>({mediaJob:mocks.job}));
vi.mock('../../../src/audio/plugins/SourcePluginPreview',()=>({renderSourcePluginPreview:mocks.preview}));
vi.mock('@tauri-apps/api/core',()=>({invoke:mocks.invoke}));
vi.mock('@tauri-apps/plugin-dialog',()=>({open:vi.fn()}));
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key})}));
vi.mock('../../../src/components/shared/ParamSlider',()=>({ParamSlider:({label,value,onChange}:{label:string;value:number;onChange:(v:number)=>void})=><input aria-label={label} type="number" value={value} onChange={e=>onChange(Number(e.target.value))}/> }));
const parameters=[{address:'100',name:'Gain',min:0,max:1,value:.2,unit:''}];
const info={parameters,state:'restored-base',latency:.004};
const pcm=[new Float32Array(4800).fill(.1),new Float32Array(4800).fill(-.1)];
const result=()=>({pcm:pcm.map(c=>new Float32Array(c)),latency:.004});
let source:AudioSource,clip:AudioSegment;
function install(){
 const initial=useProjectStore.getInitialState();useProjectStore.setState({...initial,project:{...initial.project,duration:clip.duration,tracks:[{id:'track',name:'Track',volume:1,pan:0,muted:false,solo:false,effects:[],segments:[clip]}]},sources:new Map([[source.id,source]])});
}
function view(saved?:PluginRecipe,beforeRender?:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
 if(saved){clip={...clip,sourceEdit:{sourceId:'retained',offset:0,operations:[{type:'plugin',channel:-1,ranges:[{start:0,end:4800}],targetDb:0,plugin:saved}]}};install();}
 const callbacks={onPreview:vi.fn(),onBypass:vi.fn(),onInvalidate:vi.fn(),onPrepare:vi.fn(()=>()=>true)};
 const props={source,clip,disabled:false,beforeRender,...callbacks};return {...render(<SourcePluginEffects {...props}/>),callbacks,props};
}
async function choose(){
 fireEvent.click(screen.getByRole('button',{name:'sourcePlugins.scan'}));await screen.findByRole('option',{name:'Fixture · VST3'});
 fireEvent.change(screen.getByRole('combobox'),{target:{value:'vst3:fixture'}});await screen.findByRole('button',{name:'sourcePlugins.preview'});
}
async function prepare(){fireEvent.click(screen.getByRole('button',{name:'sourcePlugins.preview'}));await waitFor(()=>expect(screen.queryByRole('status')).not.toBeInTheDocument());}
function defer<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};}
beforeEach(()=>{
 vi.resetAllMocks();useUIStore.setState({timelineRecording:false});
 const buffer={length:4800,sampleRate:48000,numberOfChannels:2,duration:.1,getChannelData:(i:number)=>pcm[i]} as AudioBuffer;
 source={id:'source',name:'Source',buffer,filePath:'/fixture/source.wav',duration:.1,sampleRate:48000,channels:2,peaks:{min:new Float32Array(),max:new Float32Array()}};
 clip={id:'clip',sourceId:source.id,trackId:'track',sourceOffset:0,startTime:0,duration:.1,gain:1,effects:[],fadeInDuration:0,fadeOutDuration:0,fadeInCurve:'linear',fadeOutCurve:'linear',name:'Clip',color:'#123456'};
 install();
 mocks.job.mockImplementation(async(_command,args)=>args.operation==='plugin-scan'?{plugins:[{id:'vst3:fixture',name:'Fixture',manufacturer:'Fixture',format:'VST3'}],warnings:[]}:info);
 mocks.preview.mockImplementation(async({channels}:{channels:Float32Array[];effect:NativeEffect})=>({pcm:channels.map(c=>new Float32Array(c)),latency:.004}));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.useRealTimers();});
it('uses the same restored base for repeated renders and recipes, never post-render DSP history',async()=>{
 const {callbacks}=view();await choose();await prepare();
 fireEvent.change(screen.getByRole('spinbutton',{name:'Gain'}),{target:{value:'.7'}});await prepare();
 const effects=mocks.preview.mock.calls.map(([input])=>input.effect);
 expect(effects.map(e=>e.state)).toEqual(['restored-base','restored-base']);expect(effects.map(e=>e.parameters)).toEqual([{'100':.2},{'100':.7}]);
 expect(callbacks.onPreview.mock.calls.map(([,recipe])=>recipe.state)).toEqual(['restored-base','restored-base']);
 expect(callbacks.onPreview).toHaveBeenLastCalledWith(pcm,expect.objectContaining({parameters:{'100':.7},latency:.004}));
 expect(mocks.job.mock.calls.every(([,args])=>args.operation!=='plugin-render')).toBe(true);
 expect(mocks.invoke).not.toHaveBeenCalled();expect(source.buffer!.getChannelData(0)).toBe(pcm[0]);
});
it('restores saved parameters together with saved state before reporting controls',async()=>{
 const {callbacks}=view({id:'vst3:fixture',name:'Fixture',parameters:{'100':.6},state:'saved-base',latency:.004});
 mocks.job.mockImplementation(async()=>({...info,state:'normalized-saved',parameters:[{...parameters[0],value:.6}]}));
 fireEvent.change(screen.getByRole('combobox'),{target:{value:'vst3:fixture'}});await screen.findByRole('button',{name:'sourcePlugins.preview'});
 expect(mocks.job).toHaveBeenCalledWith('audio_unit_plugin',expect.objectContaining({operation:'plugin-info',request:{id:'vst3:fixture',state:'saved-base',parameters:{'100':.6}}}),expect.any(AbortSignal));
 expect(screen.getByRole('spinbutton',{name:'Gain'})).toHaveValue(.6);await prepare();expect(callbacks.onPreview).toHaveBeenCalledWith(pcm,expect.objectContaining({state:'normalized-saved',parameters:{'100':.6}}));
});
it('invalidates the prepared result immediately on parameter edits and discards a late render',async()=>{
 const {callbacks}=view();await choose();const pending=defer<ReturnType<typeof result>>();mocks.preview.mockImplementationOnce(()=>pending.promise);
 fireEvent.click(screen.getByRole('button',{name:'sourcePlugins.preview'}));await waitFor(()=>expect(mocks.preview).toHaveBeenCalledOnce());const signal=mocks.preview.mock.calls[0][1] as AbortSignal,prior=callbacks.onInvalidate.mock.calls.length;
 fireEvent.change(screen.getByRole('spinbutton',{name:'Gain'}),{target:{value:'.9'}});
 expect(signal.aborted).toBe(true);expect(callbacks.onInvalidate).toHaveBeenCalledTimes(prior+1);
 await act(async()=>pending.resolve(result()));expect(callbacks.onPreview).not.toHaveBeenCalled();
});
it('suppresses late metadata after choosing a different effect or clearing the selection',async()=>{
 view();fireEvent.click(screen.getByRole('button',{name:'sourcePlugins.scan'}));await screen.findByRole('option',{name:'Fixture · VST3'});
 const pending=defer<typeof info>();mocks.job.mockImplementationOnce(()=>pending.promise);
 fireEvent.change(screen.getByRole('combobox'),{target:{value:'vst3:fixture'}});
 // Programmatic change models an already-dispatched selection event while info is pending.
 fireEvent.change(screen.getByRole('combobox'),{target:{value:''}});
 await act(async()=>pending.resolve(info));expect(screen.queryByRole('button',{name:'sourcePlugins.preview'})).not.toBeInTheDocument();expect(screen.getByRole('combobox')).toHaveValue('');
});
it.each(['cancel','disabled','unmount','recording','project','source','selection','playback'] as const)('does not publish a pending render after %s',async action=>{
 const v=view();await choose();let current=true;v.callbacks.onPrepare.mockImplementation(()=>()=>current);const pending=defer<ReturnType<typeof result>>();mocks.preview.mockImplementationOnce(()=>pending.promise);
 fireEvent.click(screen.getByRole('button',{name:'sourcePlugins.preview'}));await waitFor(()=>expect(mocks.preview).toHaveBeenCalledOnce());
 if(action==='cancel')fireEvent.click(screen.getByRole('button',{name:'common.cancel'}));
 if(action==='disabled')v.rerender(<SourcePluginEffects {...v.props} disabled/>);
 if(action==='unmount')v.unmount();
 if(action==='recording')useUIStore.setState({timelineRecording:true});
 if(action==='project')useProjectStore.setState({project:{...useProjectStore.getState().project,name:'Other'}});
 if(action==='source')useProjectStore.setState({sources:new Map([[source.id,{...source,buffer:{...source.buffer} as AudioBuffer}]])});
 if(action==='selection')current=false;
 if(action==='playback')useProjectStore.setState({isPlaying:true});
 await act(async()=>pending.resolve(result()));expect(v.callbacks.onPreview).not.toHaveBeenCalled();
 if(action!=='selection')expect((mocks.preview.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
});
it.each(['project','source','playback','recording'] as const)('latches a transient %s change even when it returns before the helper reply',async kind=>{
 const v=view();await choose();const snapshot=useProjectStore.getState(),pending=defer<ReturnType<typeof result>>();mocks.preview.mockImplementationOnce(()=>pending.promise);
 fireEvent.click(screen.getByRole('button',{name:'sourcePlugins.preview'}));await waitFor(()=>expect(mocks.preview).toHaveBeenCalledOnce());
 act(()=>{
  if(kind==='project'){useProjectStore.setState({project:{...snapshot.project}});useProjectStore.setState({project:snapshot.project});}
  if(kind==='source'){useProjectStore.setState({sources:new Map(snapshot.sources)});useProjectStore.setState({sources:snapshot.sources});}
  if(kind==='playback'){useProjectStore.setState({isPlaying:true});useProjectStore.setState({isPlaying:false});}
  if(kind==='recording'){useUIStore.setState({timelineRecording:true});useUIStore.setState({timelineRecording:false});}
 });
 await act(async()=>pending.resolve(result()));expect((mocks.preview.mock.calls[0][1] as AbortSignal).aborted).toBe(true);expect(v.callbacks.onPreview).not.toHaveBeenCalled();
});
it.each([8000,44100,48000,96000,192000])('stages the exact decoded visible window at %i Hz, without using a retained file clock',async rate=>{
 const channels=Array.from({length:rate===8000?1:2},(_,ch)=>Float32Array.from({length:4800},(_,i)=>(i+ch)/4800));
 source={...source,buffer:{length:4800,sampleRate:rate,numberOfChannels:channels.length,duration:4800/rate,getChannelData:(ch:number)=>channels[ch]} as AudioBuffer,sampleRate:rate,channels:channels.length,provenance:{path:'/old-rate/original.wav',offset:14,rate:2}};
 clip={...clip,sourceOffset:1000.4/rate,duration:2000.4/rate};install();const v=view();await choose();await prepare();
 const input=mocks.preview.mock.calls[0][0];expect(input.sampleRate).toBe(rate);expect(input.channels).toEqual(channels.map(c=>c.subarray(1000,3000)));expect(input).not.toHaveProperty('path');expect(input).not.toHaveProperty('offset');expect(v.callbacks.onPreview.mock.calls[0][0]).toEqual(input.channels);
 expect(source.filePath).toBe('/fixture/source.wav');expect(mocks.invoke).not.toHaveBeenCalled();
});
it('uses decoded generated-source PCM afresh on each render without persisting an input recording',async()=>{
 source={...source,filePath:undefined};install();const v=view();await choose();await prepare();await prepare();
 expect(mocks.preview).toHaveBeenCalledTimes(2);expect(v.callbacks.onPreview).toHaveBeenCalledTimes(2);expect(mocks.invoke).not.toHaveBeenCalled();expect(source.filePath).toBeUndefined();
});
it('matches the source editor window clamped at decoded EOF',async()=>{
 clip={...clip,sourceOffset:4700/48000,duration:200/48000};install();const v=view();await choose();await prepare();
 expect(mocks.preview.mock.calls[0][0].channels[0]).toHaveLength(100);expect(v.callbacks.onPreview.mock.calls[0][0][0]).toHaveLength(100);
});
it.each(['rate','channels','offset','duration','outside','empty'] as const)('refuses invalid decoded %s coordinates before staging',async kind=>{
 if(kind==='rate')source={...source,sampleRate:44100};
 if(kind==='channels')source={...source,channels:1};
 if(kind==='offset')clip={...clip,sourceOffset:-.1};
 if(kind==='duration')clip={...clip,duration:Infinity};
 if(kind==='outside')clip={...clip,sourceOffset:1};
 if(kind==='empty')clip={...clip,duration:.1/48000};
 install();view();await choose();await prepare();expect(mocks.preview).not.toHaveBeenCalled();expect(await screen.findByRole('alert')).toHaveTextContent('sourceEditor.invalidPcm');
});
it('waits for owner close before staging and passes cancellation/current checks into the barrier',async()=>{
 const pending=defer<void>(),before=vi.fn(()=>pending.promise),v=view(undefined,before);await choose();
 fireEvent.click(screen.getByRole('button',{name:'sourcePlugins.preview'}));expect(before).toHaveBeenCalledOnce();expect(mocks.preview).not.toHaveBeenCalled();
 const [signal,current]=before.mock.calls[0] as unknown as [AbortSignal,()=>boolean];expect(signal.aborted).toBe(false);expect(current()).toBe(true);
 await act(async()=>pending.resolve());await waitFor(()=>expect(v.callbacks.onPreview).toHaveBeenCalledOnce());
});
it.each(['cancel','unmount','selection','recording','project'] as const)('does not stage after %s while owner close is pending',async action=>{
 const pending=defer<void>(),before=vi.fn(()=>pending.promise),v=view(undefined,before);await choose();let current=true;v.callbacks.onPrepare.mockImplementation(()=>()=>current);
 fireEvent.click(screen.getByRole('button',{name:'sourcePlugins.preview'}));expect(before).toHaveBeenCalledOnce();
 if(action==='cancel')fireEvent.click(screen.getByRole('button',{name:'common.cancel'}));
 if(action==='unmount')v.unmount();
 if(action==='selection')current=false;
 if(action==='recording')act(()=>{useUIStore.setState({timelineRecording:true});useUIStore.setState({timelineRecording:false});});
 if(action==='project')act(()=>{const project=useProjectStore.getState().project;useProjectStore.setState({project:{...project}});useProjectStore.setState({project});});
 await act(async()=>pending.resolve());expect(mocks.preview).not.toHaveBeenCalled();expect(v.callbacks.onPreview).not.toHaveBeenCalled();
});
it('allows the ownership barrier to stop an existing arrangement before preparing',async()=>{
 useProjectStore.setState({isPlaying:true});const v=view(undefined,async()=>{useProjectStore.setState({isPlaying:false});});await choose();await prepare();expect(v.callbacks.onPreview).toHaveBeenCalledOnce();
});
it('debounces automatic preview after rapid edits using only the latest parameters and stable base',async()=>{
 const v=view();await choose();fireEvent.click(screen.getByRole('checkbox',{name:'sourcePlugins.autoPreview'}));
 for(const value of ['.3','.5','.8'])fireEvent.change(screen.getByRole('spinbutton',{name:'Gain'}),{target:{value}});
 await waitFor(()=>expect(v.callbacks.onPreview).toHaveBeenCalledOnce());expect(mocks.preview).toHaveBeenCalledOnce();
 expect(mocks.preview.mock.calls[0][0].effect).toMatchObject({parameters:{'100':.8},state:'restored-base'});
});
it('keeps a newer render intact when a cancelled old job eventually fails',async()=>{
 const v=view();await choose();let reject!:(error:Error)=>void;mocks.preview.mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail;}));
 fireEvent.click(screen.getByRole('button',{name:'sourcePlugins.preview'}));await waitFor(()=>expect(mocks.preview).toHaveBeenCalledOnce());
 fireEvent.change(screen.getByRole('spinbutton',{name:'Gain'}),{target:{value:'.6'}});await prepare();
 await act(async()=>reject(new Error('old failure')));expect(screen.queryByRole('alert')).not.toBeInTheDocument();
 expect(v.callbacks.onPreview).toHaveBeenCalledOnce();expect(v.callbacks.onPreview).toHaveBeenCalledWith(pcm,expect.objectContaining({parameters:{'100':.6}}));
});
it('releases transient-state subscriptions after an unsuccessful helper pass',async()=>{
 const v=view();await choose();const subscribeProject=vi.spyOn(useProjectStore,'subscribe'),subscribeUI=vi.spyOn(useUIStore,'subscribe');
 mocks.preview.mockRejectedValueOnce(new Error('helper failed'));await prepare();expect(await screen.findByRole('alert')).toHaveTextContent('helper failed');
 const failedSignal=mocks.preview.mock.calls[0][1] as AbortSignal;act(()=>{useUIStore.setState({timelineRecording:true});useUIStore.setState({timelineRecording:false});});expect(failedSignal.aborted).toBe(false);
 expect(subscribeProject).toHaveBeenCalledOnce();expect(subscribeUI).toHaveBeenCalledOnce();subscribeProject.mockRestore();subscribeUI.mockRestore();await prepare();expect(v.callbacks.onPreview).toHaveBeenCalledOnce();
});
