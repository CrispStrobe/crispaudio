import {useEffect,useRef,useState} from 'react';
import {FileAudio} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {useSettingsStore} from '../../stores/settingsStore';
import {useUIStore} from '../../stores/uiStore';
import {ToolButton} from '../common/ToolButton';
import {InfoButton} from '../common/InfoButton';
import {CrispFiles} from './CrispTools';
import {crispTranscribe,crispTranscribeFile,type AsrOptions,type AsrResult,type PcmSource} from '../../lib/crispasr';

const COHERE_NANO_MODEL='cohere-transcribe-2-nano-q4_k.gguf';
const COHERE_NANO_REPO='cstr/cohere-transcribe-2.0-nano-GGUF';

/** Run CrispASR ASR on already-decoded PCM and hand the word-timed JSON back.
 * The CLI owns model resolution and auto-download; this panel only collects
 * explicit paths and options. */
export function TranscriptionPanel({disabled=false,getAudio,onResult,label,filePath}:{disabled?:boolean;getAudio:(signal:AbortSignal)=>Promise<PcmSource>;onResult:(result:AsrResult)=>void;label?:string;filePath?:string}){
 const {t}=useTranslation(),paths=useSettingsStore(s=>s.crispasr),recording=useUIStore(s=>s.timelineRecording);
 const [preset,setPreset]=useState<'cohere-nano-q4k'|'custom'>('cohere-nano-q4k');
 const [backend,setBackend]=useState('cohere_v2'),[language,setLanguage]=useState('de');
 const [hfRepo,setHfRepo]=useState(COHERE_NANO_REPO);
 const [vad,setVad]=useState(false),[diarize,setDiarize]=useState(true),[speakers,setSpeakers]=useState(0);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState(''),[progress,setProgress]=useState(''),[consent,setConsent]=useState(false);
 const job=useRef<AbortController|null>(null),alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;job.current?.abort();};},[]);
 useEffect(()=>{if(recording)job.current?.abort();},[recording]);
 const run=async()=>{
  job.current?.abort();const controller=new AbortController();job.current=controller;
  setBusy(true);setError('');setStatus('');setProgress('');
  try{
   const source=await getAudio(controller.signal);controller.signal.throwIfAborted();
   const options:AsrOptions={
    executable:paths.executable,
    model:paths.asr||(preset==='cohere-nano-q4k'?COHERE_NANO_MODEL:'auto'),
    language,
    backend:preset==='cohere-nano-q4k'?'cohere_v2':backend||undefined,
    hfRepo:paths.asr?undefined:hfRepo||undefined,
    cacheDir:paths.asrCache||undefined,
    autoDownload:true,requireWords:true,vad,diarize,
    diarizeMethod:diarize?'foxnose':undefined,
    diarizeEmbedder:diarize?'auto':undefined,
    diarizeNumSpeakers:diarize&&speakers>0?speakers:undefined,
    threads:4,
   };
   const result=filePath?await crispTranscribeFile(filePath,options,controller.signal):await crispTranscribe(source!,options,controller.signal,(done,total)=>setProgress(t('crisp.transcribe.progress',{done,total})),paths.asrCache||undefined);
   if(!alive.current||controller.signal.aborted)return;
   const words=result.segments.reduce((n,s)=>n+(s.words?.length??0),0);
   const speakerCount=new Set(result.segments.map(s=>s.speaker).filter(Boolean)).size;
   setStatus(t('crisp.transcribe.result',{segments:result.segments.length,words,speakers:speakerCount}));
   const label=language==='de'?'Sprecher':'Speaker';
   onResult({...result,segments:result.segments.map(s=>({...s,speaker:s.speaker?.replace(/\(?speaker\s+(\d+)\)?/gi,(_m,n)=>`${label} ${Number(n)+1}`)}))});
  }catch(e){
   if(alive.current&&!controller.signal.aborted)setError(t(e instanceof Error?e.message:String(e)));
  }finally{if(alive.current&&job.current===controller)setBusy(false);}
 };
 const cohere=preset==='cohere-nano-q4k';
 return <details className="border-t border-gray-700 pt-2" data-transcription onToggle={e=>{if(!e.currentTarget.open)job.current?.abort();}}>
  <summary className="cursor-pointer py-2">{label??t('crisp.transcribe.title')}</summary>
  <div className="space-y-2">
   <div className="flex items-center gap-1"><p className="flex-1 text-xs text-gray-400">{t('crisp.transcribe.help')}</p><InfoButton label={t('crisp.helpLabel',{tool:t('crisp.transcribe.title')})}>{t('crisp.transcribe.info')}</InfoButton></div>
   <CrispFiles kinds={['executable','asr','asrCache']} status={false}/>
   <label className="flex items-center justify-between gap-2 text-xs">{t('crisp.transcribe.preset')}<select className="min-h-11 min-w-0 flex-1 rounded bg-gray-800 px-2" value={preset} onChange={e=>{setPreset(e.target.value as typeof preset);setError('');}}><option value="cohere-nano-q4k">{t('crisp.transcribe.cohereNano')}</option><option value="custom">{t('crisp.transcribe.custom')}</option></select></label>
   {!cohere&&<>
    <label className="flex items-center justify-between gap-2 text-xs">{t('crisp.transcribe.backend')}<select className="min-h-11 min-w-0 flex-1 rounded bg-gray-800 px-2" value={backend} onChange={e=>setBackend(e.target.value)}>{['whisper','parakeet','cohere_v2','cohere','canary','qwen3','voxtral'].map(name=><option key={name}>{name}</option>)}</select></label>
    <label className="flex items-center justify-between gap-2 text-xs">{t('crisp.transcribe.hfRepo')}<input className="min-h-11 min-w-0 flex-1 rounded bg-gray-800 px-2" value={hfRepo} onChange={e=>setHfRepo(e.target.value)} placeholder={t('crisp.transcribe.hfRepoPlaceholder')}/></label>
   </>}
   <label className="flex items-center justify-between gap-2 text-xs">{t('crisp.transcribe.language')}<select className="min-h-11 min-w-0 flex-1 rounded bg-gray-800 px-2" value={language} onChange={e=>setLanguage(e.target.value)}>{['de','en','auto','fr','it','es','nl','pl','pt','tr','ar'].map(name=><option key={name}>{name}</option>)}</select></label>
   <div className="flex flex-wrap gap-3">
    <label className="flex min-h-11 items-center gap-1 text-xs"><input type="checkbox" checked={vad} onChange={e=>setVad(e.target.checked)}/>{t('crisp.transcribe.vad')}</label>
    <label className="flex min-h-11 items-center gap-1 text-xs"><input type="checkbox" checked={diarize} onChange={e=>setDiarize(e.target.checked)}/>{t('crisp.transcribe.diarize')}</label>
    {diarize&&<label className="flex min-h-11 items-center gap-1 text-xs">{t('crisp.transcribe.speakers')}<input type="number" min={0} max={16} className="w-16 rounded bg-gray-800 px-2 py-1" value={speakers} onChange={e=>setSpeakers(Math.max(0,Math.min(16,Number(e.target.value)||0)))}/><span className="text-gray-400">{t('crisp.transcribe.auto')}</span></label>}
   </div>
   <div className="flex flex-wrap gap-1"><ToolButton icon={FileAudio} label={t('crisp.transcribe.run')} disabled={disabled||busy||!paths.executable||!consent} onClick={()=>void run()}/>{busy&&<button className="timeline-tool" onClick={()=>job.current?.abort()}>{t('common.cancel')}</button>}</div>
   <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/><span>{t('crisp.transcribe.consent')}<span className="block text-gray-400">{t('crisp.transcribe.consentHelp')}</span></span></label>
   {busy&&<p className="text-xs" role="status">{progress||t('crisp.transcribe.running')}</p>}
   {status&&<p className="text-xs" role="status">{status}</p>}
   {error&&<p role="alert" className="text-xs text-amber-300 break-words">{error}</p>}
  </div>
 </details>;
}
