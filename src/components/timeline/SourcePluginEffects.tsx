import {useEffect,useRef,useState} from 'react';
import {useTranslation} from 'react-i18next';
import {open} from '@tauri-apps/plugin-dialog';
import {invoke} from '@tauri-apps/api/core';
import {mediaJob} from '../../lib/mediaJob';
import {renderSourcePluginPreview} from '../../audio/plugins/SourcePluginPreview';
import {ParamSlider} from '../shared/ParamSlider';
import {InfoButton} from '../common/InfoButton';
import {useUIStore} from '../../stores/uiStore';
import {useProjectStore} from '../../stores/projectStore';
import type {AudioSource,AudioSegment,PluginRecipe,NativeEffect} from '../../types/audio';
interface Plugin {id:string;name:string;manufacturer:string;format?:'AU'|'VST3'}
interface ScanReport {plugins:Plugin[];warnings:{path:string;reason:string}[]}
interface Parameter {address:string;name:string;min:number;max:number;value:number;unit:string}
interface PluginInfo {parameters:Parameter[];state:string;latency:number;path?:string;sampleRate?:number}
/** Desktop AU effects run in a cancellable helper; the source editor owns preview and commit. */
export function SourcePluginEffects({source,clip,disabled,onPreview,onBypass,onPrepare,onInvalidate,onConfiguration,onBusyChange,beforeRender,nativeLive=false,nativeBypass=false}:{onBusyChange?:(busy:boolean)=>void;nativeLive?:boolean;nativeBypass?:boolean;beforeRender?:(signal:AbortSignal,current:()=>boolean)=>Promise<void>;onConfiguration?:(effect:NativeEffect|null)=>void;onInvalidate?:()=>void;onPrepare?:()=>()=>boolean;source:AudioSource;clip:AudioSegment;disabled:boolean;onPreview:(pcm:Float32Array[],recipe:PluginRecipe)=>void;onBypass:(bypass:boolean)=>void}){
 const {t}=useTranslation(),saved=[...(clip.sourceEdit?.operations??[])].reverse().find(o=>o.plugin)?.plugin,[folders,setFolders]=useState<string[]>(()=>{try{const v=JSON.parse(localStorage.getItem('crispaudio-plugin-folders')??'[]');return Array.isArray(v)?v.filter(p=>typeof p==='string').slice(0,8):[];}catch{return [];}}),[plugins,setPlugins]=useState<Plugin[]>([]),[warnings,setWarnings]=useState<ScanReport['warnings']>([]),[id,setId]=useState(''),[info,setInfo]=useState<PluginInfo>(),[params,setParams]=useState<Record<string,number>>(saved?.parameters??{}),[busy,setBusy]=useState(false),[error,setError]=useState(''),[bypass,setBypass]=useState(false),[live,setLive]=useState(false);
 const job=useRef<AbortController|null>(null),alive=useRef(true),latest=useRef({params,id}),renderLatest=useRef<()=>void>(()=>{}),state=useRef(saved?.state??'');
 useEffect(()=>{latest.current={params,id};},[params,id]);
 useEffect(()=>{onBusyChange?.(busy);},[busy,onBusyChange]);
 useEffect(()=>()=>onBusyChange?.(false),[onBusyChange]);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;job.current?.abort();};},[]);
 // A source recipe always starts from the state restored by plugin-info.
 // Render results may contain transient DSP history and never seed another pass.
 const invalidate=()=>{job.current?.abort();job.current=null;setBusy(false);onInvalidate?.();};
 useEffect(()=>{if(disabled)job.current?.abort();},[disabled]);
 const changeParameter=(address:string,value:number)=>{invalidate();const next={...latest.current.params,[address]:value};latest.current={...latest.current,params:next};setParams(next);};
 useEffect(()=>{const plugin=plugins.find(p=>p.id===id);onConfiguration?.(id&&info?{instanceId:'source-effect',pluginId:id,name:plugin?.name??saved?.name??id,format:plugin?.format??(id.startsWith('vst3:')?'VST3':'AU'),enabled:true,bypass:false,parameters:{...params},state:state.current}:null);},[id,info,params,plugins,saved,onConfiguration]);
 const action=async(task:(signal:AbortSignal,abort:()=>void)=>Promise<void>)=>{job.current?.abort();const controller=new AbortController();job.current=controller;setBusy(true);setError('');try{await task(controller.signal,()=>controller.abort());}catch(e){if(alive.current&&job.current===controller&&!controller.signal.aborted)setError(String(e));}finally{if(alive.current&&job.current===controller)setBusy(false);}};
 const scan=(paths=folders)=>void action(async signal=>{const result=await mediaJob<ScanReport>('audio_unit_plugin',{operation:'plugin-scan',request:{folders:paths,report:true}},signal);if(alive.current&&!signal.aborted){setPlugins(result.plugins);setWarnings(result.warnings);}});
 const choose=(next:string)=>{invalidate();latest.current={params:{},id:next};setId(next);setInfo(undefined);setLive(false);setBypass(false);onBypass(nativeLive?false:true);state.current=next===saved?.id?saved.state:'';if(!next){setParams({});return;}void action(async signal=>{const result=await mediaJob<PluginInfo>('audio_unit_plugin',{operation:'plugin-info',request:{id:next,state:state.current,...(next===saved?.id?{parameters:{...saved.parameters}}:{})}},signal);signal.throwIfAborted();if(alive.current&&latest.current.id===next){setInfo(result);state.current=result.state;const values=Object.fromEntries(result.parameters.map(p=>[p.address,p.value]));latest.current={id:next,params:values};setParams(values);}});};
 const render=()=>void action(async(signal,abort)=>{
  if(disabled||useUIStore.getState().timelineRecording)return;
  const requestCurrent=onPrepare?.()??(()=>true),current={id:latest.current.id,params:{...latest.current.params},state:state.current},snapshot=useProjectStore.getState(),buffer=source.buffer;
  const active=snapshot.project.tracks.flatMap(t=>t.segments).find(c=>c.id===clip.id);
  if(!active||active.sourceId!==clip.sourceId||active.sourceOffset!==clip.sourceOffset||active.duration!==clip.duration||snapshot.sources.get(clip.sourceId)?.buffer!==buffer)throw new Error(t('sourceEditor.changed'));
  if(!buffer)throw new Error(t('pcmRegion.editExcerpt'));
  const rate=buffer.sampleRate,start=Math.round(clip.sourceOffset*rate),frames=Math.min(buffer.length-start,Math.round(clip.duration*rate));
  if(source.sampleRate!==rate||source.channels!==buffer.numberOfChannels||!Number.isFinite(clip.sourceOffset)||clip.sourceOffset<0||!Number.isFinite(clip.duration)||clip.duration<=0||!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(frames)||frames<=0)throw new Error(t('sourceEditor.invalidPcm'));
  const isCurrent=()=>{const next=useProjectStore.getState();return !signal.aborted&&alive.current&&requestCurrent()&&!useUIStore.getState().timelineRecording&&next.project===snapshot.project&&next.sources===snapshot.sources&&next.sources.get(clip.sourceId)?.buffer===buffer;};
  // Observe transitions throughout the helper lifetime. Returning to the same
  // project/PCM or stopping recording again does not revive an invalidated pass.
  const unsubscribeProject=useProjectStore.subscribe(next=>{if(next.project!==snapshot.project||next.sources!==snapshot.sources||next.isPlaying)abort();});
  const unsubscribeUI=useUIStore.subscribe(next=>{if(next.timelineRecording)abort();});
  try{
   if(beforeRender)await beforeRender(signal,isCurrent);
   signal.throwIfAborted();if(!isCurrent()||useProjectStore.getState().isPlaying)return;
   // The decoded visible window is authoritative, regardless of a retained file's
   // rate, offset or existence. SourceEditor applies its channel/range mask later.
   const channels=Array.from({length:buffer.numberOfChannels},(_,ch)=>buffer.getChannelData(ch).subarray(start,start+frames)),plugin=plugins.find(p=>p.id===current.id),name=plugin?.name??saved?.name??current.id;
   const result=await renderSourcePluginPreview({channels,sampleRate:rate,effect:{instanceId:'source-effect',pluginId:current.id,name,format:plugin?.format??(current.id.startsWith('vst3:')?'VST3':'AU'),enabled:true,bypass:false,parameters:current.params,state:current.state}},signal);
   signal.throwIfAborted();if(!isCurrent()||useProjectStore.getState().isPlaying)return;
   setInfo(previous=>previous?{...previous,latency:result.latency,state:current.state}:previous);setBypass(false);
   onPreview(result.pcm,{id:current.id,name,parameters:current.params,state:current.state,latency:result.latency});
  }finally{unsubscribeProject();unsubscribeUI();}
 });
 useEffect(()=>{renderLatest.current=render;});
 useEffect(()=>{if(!live||bypass||disabled||nativeLive)return;const timer=setTimeout(()=>renderLatest.current(),350);return()=>clearTimeout(timer);},[params,id,live,bypass,disabled,nativeLive]);
 return <div className="space-y-2"><div className="flex flex-wrap gap-2 items-center"><button className="timeline-tool" disabled={busy||disabled} onClick={()=>scan()}>{t('sourcePlugins.scan')}</button><button className="timeline-tool" disabled={busy||disabled} onClick={()=>void action(async()=>{const picked=await open({directory:true,multiple:false,title:t('sourcePlugins.folder')});if(typeof picked==='string'){await invoke('remember_plugin_folder',{path:picked});if(!alive.current)return;const next=[...new Set([...folders,picked])].slice(-8);localStorage.setItem('crispaudio-plugin-folders',JSON.stringify(next));setFolders(next);scan(next);}})}>{t('sourcePlugins.folder')}</button><InfoButton label={t('sourcePlugins.info')}>{t('sourcePlugins.help')}</InfoButton></div><select aria-label={t('sourcePlugins.plugin')} value={id} className="w-full min-h-11 bg-gray-800 p-2" disabled={busy||disabled} onChange={e=>choose(e.target.value)}><option value="">{t('sourcePlugins.choose')}</option>{plugins.map(p=><option key={p.id} value={p.id}>{p.name} · {p.format??'AU'}</option>)}{saved&&!plugins.some(p=>p.id===saved.id)&&<option value={saved.id}>{saved.name}</option>}</select>{warnings.length>0&&<details className="text-sm text-amber-300"><summary className="min-h-11 content-center cursor-pointer">{t('sourcePlugins.skipped',{count:warnings.length})}</summary><ul className="space-y-2 break-words">{warnings.map((w,i)=><li key={i}><span>{w.path}</span><pre className="whitespace-pre-wrap text-xs">{w.reason}</pre></li>)}</ul></details>}{id&&info&&<><div className="flex flex-wrap gap-2 items-center"><button className="timeline-tool" disabled={busy||disabled} onClick={render}>{t('sourcePlugins.preview')}</button><label className="min-h-11 flex gap-1 items-center"><input type="checkbox" checked={nativeLive?nativeBypass:bypass} disabled={busy} onChange={e=>{job.current?.abort();if(nativeLive){onBypass(e.target.checked);return;}setBypass(e.target.checked);onBypass(e.target.checked);if(!e.target.checked)render();}}/>{t('sourcePlugins.bypass')}</label><label className="min-h-11 flex gap-1 items-center"><input type="checkbox" checked={live} disabled={disabled||nativeLive} onChange={e=>setLive(e.target.checked)}/>{t('sourcePlugins.autoPreview')}</label><span className="text-xs">{t('sourcePlugins.latency',{ms:(info.latency*1000).toFixed(1)})}</span></div><details><summary className="min-h-11 content-center cursor-pointer">{t('sourcePlugins.parameters')}</summary><fieldset disabled={disabled} className="space-y-2">{info.parameters.map(p=><div key={p.address}><ParamSlider label={p.name} value={params[p.address]??p.value} min={p.min} max={p.max} step={p.unit==='Hz'||p.unit==='Cents'?1:(p.max-p.min)/1000||1} unit={p.unit} liveNumber={nativeLive} onChange={v=>changeParameter(p.address,v)}/></div>)}</fieldset></details></>}{busy&&<div className="flex gap-2 items-center"><span role="status">{t('sourcePlugins.processing')}</span><button className="timeline-tool" onClick={()=>job.current?.abort()}>{t('common.cancel')}</button></div>}{error&&<p role="alert" className="text-amber-300">{error}</p>}</div>;
}
