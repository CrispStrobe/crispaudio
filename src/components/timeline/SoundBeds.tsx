import {useEffect,useMemo,useRef,useState} from 'react';
import {useTranslation} from 'react-i18next';
import {invoke} from '@tauri-apps/api/core';
import {Modal} from '../common/Modal';
import {InfoButton} from '../common/InfoButton';
import {useTimelineTool} from '../../hooks/useTimelineTool';
import {useProjectStore} from '../../stores/projectStore';
import {useUIStore} from '../../stores/uiStore';
import {isTauri} from '../../lib/native';
import {encodeAudioBufferWav} from '../../lib/wavExport';
import {computeWaveformPeaks} from '../../audio/utils/audioBufferUtils';
import {SOUND_BED_PRESETS,renderSoundBed,type SoundBedAudio,type SoundBedPreset} from '../../lib/soundBeds';
import type {AudioSource} from '../../types/audio';

function makeAudioBuffer(ctx:BaseAudioContext,audio:SoundBedAudio):AudioBuffer{
 const buffer=ctx.createBuffer(2,audio.left.length,audio.sampleRate);
 buffer.copyToChannel(audio.left,0);buffer.copyToChannel(audio.right,1);
 return buffer;
}

export function SoundBeds(){
 const {t}=useTranslation(),recording=useUIStore(s=>s.timelineRecording);
 const [open,setOpen]=useState(false),[presetId,setPresetId]=useState('warm-teal'),[duration,setDuration]=useState('30'),[seed,setSeed]=useState('0');
 const [busy,setBusy]=useState(false),[previewing,setPreviewing]=useState(false),[error,setError]=useState('');
 const previewRef=useRef<{ctx:AudioContext;source:AudioBufferSourceNode}|null>(null);
 const categories=useMemo(()=>Array.from(new Set(SOUND_BED_PRESETS.map(p=>p.category))),[]);
 const preset=SOUND_BED_PRESETS.find(p=>p.id===presetId)??SOUND_BED_PRESETS[0] as SoundBedPreset;
 const releasePreview=()=>{const live=previewRef.current;previewRef.current=null;if(live){live.source.onended=null;try{live.source.stop();}catch{/* already stopped */}void live.ctx.close().catch(()=>undefined);}};
 const stopPreview=()=>{setPreviewing(false);releasePreview();};
 useEffect(()=>()=>{releasePreview();},[]);
 useTimelineTool('sound-beds',()=>{setError('');setOpen(true);},!recording);
 const close=()=>{if(busy)return;stopPreview();setOpen(false);};
 const render=()=>{
  const seconds=Number(duration);
  if(!Number.isFinite(seconds)||seconds<2||seconds>600)throw new Error(t('soundBeds.durationError'));
  const seedValue=Number(seed);
  if(!Number.isFinite(seedValue))throw new Error(t('soundBeds.seedError'));
  return renderSoundBed({presetId:preset.id,duration:seconds,seed:Math.trunc(seedValue)>>>0});
 };
 const preview=async()=>{
  if(busy||recording)return;
  stopPreview();setError('');
  try{
   await Promise.resolve();
   const audio=render();
   const ctx=new AudioContext();
   const source=ctx.createBufferSource(),buffer=makeAudioBuffer(ctx,audio);
   source.buffer=buffer;source.connect(ctx.destination);source.onended=()=>{if(previewRef.current?.source===source){previewRef.current=null;setPreviewing(false);void ctx.close().catch(()=>undefined);}};
   previewRef.current={ctx,source};source.start();setPreviewing(true);
  }catch(e){releasePreview();setPreviewing(false);setError(e instanceof Error?e.message:t('soundBeds.error'));}
 };
 const insert=async()=>{
  if(busy||recording)return;
  stopPreview();setBusy(true);setError('');
  try{
   await new Promise(resolve=>setTimeout(resolve,0));
   const audio=render();
   const buffer=makeAudioBuffer(new OfflineAudioContext(2,1,48000),audio);
   let filePath:string|undefined;
   if(isTauri()){
    const wav=await encodeAudioBufferWav(buffer,32);
    filePath=await invoke<string>('persist_recording',new Uint8Array(await wav.arrayBuffer()));
   }
   const source:AudioSource={id:crypto.randomUUID(),name:`${preset.name} sound bed`,buffer,duration:audio.duration,sampleRate:audio.sampleRate,channels:2,peaks:computeWaveformPeaks(audio.left,1200),...(filePath?{filePath}:{})};
   const state=useProjectStore.getState();
   state.setIsPlaying(false);
   state.importAudioSource(source,state.playheadPosition,{newTrack:`Sound bed · ${preset.name}`});
   setOpen(false);
  }catch{setError(t('soundBeds.error'));}
  finally{setBusy(false);}
 };
 const input='min-h-11 w-full bg-gray-800 rounded px-2 text-sm';
 return <Modal isOpen={open} onClose={close} title={t('soundBeds.title')} widthClass="max-w-xl">
  <div className="space-y-3 text-sm">
   <p className="text-gray-300">{t('soundBeds.intro')}</p>
   <label className="block">{t('soundBeds.preset')}
    <select aria-label={t('soundBeds.preset')} className={`${input} mt-1`} value={preset.id} disabled={busy} onChange={e=>{setPresetId(e.target.value);setError('');}}>
     {categories.map(category=><optgroup key={category} label={category}>{SOUND_BED_PRESETS.filter(p=>p.category===category).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>)}
    </select>
   </label>
   <p className="text-xs text-gray-400">{preset.description} · {preset.tempo} BPM · {preset.key} {preset.mode}</p>
   <div className="grid grid-cols-2 gap-3">
    <label className="block">{t('soundBeds.duration')}<input aria-label={t('soundBeds.duration')} className={`${input} mt-1`} type="number" min={2} max={600} step={1} value={duration} disabled={busy} onChange={e=>setDuration(e.target.value)}/></label>
    <label className="block">{t('soundBeds.seed')}<input aria-label={t('soundBeds.seed')} className={`${input} mt-1`} type="number" step={1} value={seed} disabled={busy} onChange={e=>setSeed(e.target.value)}/></label>
   </div>
   <InfoButton label={`${t('common.help')}: ${t('soundBeds.title')}`}><p>{t('soundBeds.help')}</p></InfoButton>
   {error&&<p role="alert" className="text-red-300 break-words">{error}</p>}
   {busy&&<p role="status" className="text-indigo-300">{t('soundBeds.generating')}</p>}
   <div className="flex flex-wrap justify-end gap-2">
    <button className="timeline-tool" disabled={busy||recording} onClick={()=>void (previewing?Promise.resolve(stopPreview()):preview())}>{previewing?t('soundBeds.stop'):t('soundBeds.preview')}</button>
    <button className="timeline-tool" onClick={close} disabled={busy}>{t('common.cancel')}</button>
    <button className="timeline-tool" disabled={busy||recording} onClick={()=>void insert()}>{t('soundBeds.insert')}</button>
   </div>
  </div>
 </Modal>;
}
