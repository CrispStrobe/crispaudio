import {Captions, ChevronDown, ChevronUp, Eye, EyeOff, ImagePlus, Lock, Plus, RefreshCw, Save, Trash2, Type, Unlock} from 'lucide-react';
import type {ReactNode} from 'react';
import {useState,useEffect,useRef} from 'react';
import {useTranslation} from 'react-i18next';
import {ToolButton} from '../common/ToolButton';
import {open} from '../../lib/nativeDialog';
import {rememberResources} from '../../lib/resourceAccess';
import {readTextFile} from '@tauri-apps/plugin-fs';
import {Modal} from '../common/Modal';
import {NumberField} from './NumberField';
import {useProjectStore} from '../../stores/projectStore';
import {useUIStore} from '../../stores/uiStore';
import {DEFAULT_TITLE,TITLE_PRESETS,TITLE_FONTS,titlePose,validGraphics,validTitle,captionVtt} from '../../lib/graphics';
import {pictureAt,pictureTracks} from '../../lib/pictureComposition';
import {graphicAsVideo} from '../../lib/graphics';
import {parseTranscript,transcriptSrt,saveText} from '../../lib/transcript';
import {TITLE_TEMPLATES,parseTitleCsv,presetTemplate,renderTitleClips,type TitleMotion,type TitleTemplate} from '../../lib/titleTemplates';
import {timelineDuration} from '../../lib/timelineView';
import type {TitleStyle,GraphicClip,GraphicTrack,CaptionTrack,TimelineProject,TitlePreset} from '../../types/audio';

function Field({label,children,className=''}:{label:string;children:ReactNode;className?:string}){
 return <label className={`gfx-field ${className}`}><span className="gfx-label">{label}</span>{children}</label>;
}

function Section({title,children,actions}:{title:string;children:ReactNode;actions?:ReactNode}){
 return <section className="gfx-section"><header><h3>{title}</h3>{actions}</header>{children}</section>;
}

function IconButton({label,onClick,children,active=false,danger=false,disabled=false}:{label:string;onClick:()=>void;children:ReactNode;active?:boolean;danger?:boolean;disabled?:boolean}){
 return <button type="button" className={`gfx-icon${active?' is-active':''}${danger?' is-danger':''}`} title={label} aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick}>{children}</button>;
}

function TitleStyleFields({style,onChange}:{style:TitleStyle;onChange:(style:TitleStyle)=>void}){
 const {t}=useTranslation();
 const change=(patch:Partial<TitleStyle>)=>{const next={...style,...patch};if(!validTitle(next))return false;onChange(next);return true;};
 return <div className="gfx-grid">
  <Field label={t('graphics.font')} className="gfx-span-2"><input list="crispaudio-title-fonts" value={style.font} onChange={e=>change({font:e.target.value})}/><datalist id="crispaudio-title-fonts">{TITLE_FONTS.map(font=><option key={font} value={font}/>)}</datalist></Field>
  <Field label={t('graphics.align')}><select value={style.align} onChange={e=>change({align:e.target.value as TitleStyle['align']})}>{(['left','center','right'] as const).map(align=><option key={align} value={align}>{t(`graphics.${align}`)}</option>)}</select></Field>
  <Field label={t('graphics.size')}><NumberField width="w-full" label={t('graphics.size')} value={style.size} min={.01} max={.3} step={.005} onCommit={v=>change({size:v})}/></Field>
  <Field label={t('graphics.boxWidth')}><NumberField width="w-full" label={t('graphics.boxWidth')} value={style.boxWidth} min={.1} max={1} step={.01} onCommit={v=>change({boxWidth:v})}/></Field>
  <Field label={t('graphics.lineHeight')}><NumberField width="w-full" label={t('graphics.lineHeight')} value={style.lineHeight} min={1} max={2} step={.01} onCommit={v=>change({lineHeight:v})}/></Field>
  <Field label={t('graphics.backgroundOpacity')}><NumberField width="w-full" label={t('graphics.backgroundOpacity')} value={style.backgroundOpacity} min={0} max={1} step={.01} onCommit={v=>change({backgroundOpacity:v})}/></Field>
  <Field label={t('graphics.slant')}><NumberField width="w-full" label={t('graphics.slant')} value={style.slant??0} min={0} max={.45} step={.01} onCommit={v=>change({slant:v})}/></Field>
  <Field label={t('graphics.color')}><input type="color" value={style.color} onChange={e=>change({color:e.target.value})}/></Field>
  <Field label={t('graphics.background')}><input type="color" value={style.background} onChange={e=>change({background:e.target.value})}/></Field>
 </div>;
}

function CaptionEditor({caption,update}:{caption:CaptionTrack;update:(caption:CaptionTrack)=>boolean}){
 const {t}=useTranslation(),project=useProjectStore(s=>s.project),[error,setError]=useState('');
 const request=useRef(0);
 useEffect(()=>()=>{ request.current++; },[]);
 const action=async(task:(id:number)=>Promise<void>)=>{
   const id=++request.current;
   setError('');
   try { await task(id); }
   catch(e) { if(request.current===id)setError(t(e instanceof Error?e.message:String(e))); }
 };
 // A wholesale replacement can be in a different language. Preserve the
 // original FCPXML role only for edits to the existing cues.
 const replaceCues=(cues:CaptionTrack['cues'])=>{
   if(!cues.length||!update({...caption,fcpxRole:undefined,
     cues:cues.map(({start,end,text})=>({id:crypto.randomUUID(),start,end,text}))}))
     throw new Error('graphics.captionReplacementInvalid');
 };
 const importCaptions=async(id:number)=>{
   const path=await open({filters:[{name:'SRT / VTT',extensions:['srt','vtt']}]});
   if(typeof path!=='string'||request.current!==id)return;
   const text=await readTextFile(path);
   if(request.current!==id)return;
   if(useProjectStore.getState().project!==project)throw new Error('usability.importProjectChanged');
   let cues:CaptionTrack['cues'];
   try { cues=parseTranscript(text); }
   catch { throw new Error('graphics.captionReplacementInvalid'); }
   replaceCues(cues);
 };
 return <fieldset disabled={caption.locked} className="space-y-3">
  <div className="gfx-actions">
   <label className="gfx-inline-check"><input type="checkbox" checked={caption.burnIn} onChange={e=>update({...caption,burnIn:e.target.checked})}/>{t('graphics.burnIn')}</label>
   <button className="timeline-tool" disabled={!project.transcript?.length}
     onClick={()=>void action(async()=>replaceCues(project.transcript??[]))}>{t('graphics.fromTranscript')}</button>
   <button className="timeline-tool" onClick={()=>void action(importCaptions)}>{t('graphics.importCaptions')}</button>
   {(['srt','vtt'] as const).map(format=><button key={format} className="timeline-tool" disabled={!caption.cues.length}
     onClick={()=>void action(()=>{
       const write=format==='srt'?transcriptSrt:captionVtt;
       return saveText(write(caption.cues,project.frameRate),project.name,format);
     })}>{format.toUpperCase()}</button>)}
  </div>
  <details className="gfx-details"><summary>{t('graphics.style')}</summary><TitleStyleFields style={caption.style} onChange={style=>update({...caption,style})}/></details>
  <div className="gfx-actions"><button className="timeline-tool" onClick={()=>{const start=useProjectStore.getState().playheadPosition;update({...caption,cues:[...caption.cues,{id:crypto.randomUUID(),start,end:start+2,text:t('graphics.newCaption')}].sort((a,b)=>a.start-b.start)});}}><Plus/>{t('graphics.addCue')}</button></div>
  <div className="gfx-cue-list">{caption.cues.map(cue=><div key={cue.id} className="gfx-cue">
   <div className="gfx-grid">
    {(['start','end'] as const).map(key=><Field key={key} label={t(`graphics.${key}`)}><NumberField width="w-full" label={t(`graphics.${key}`)} value={cue[key]} min={0} step={.001} onCommit={v=>{if(key==='start'?v>=cue.end:v<=cue.start)return false;update({...caption,cues:caption.cues.map(c=>c.id===cue.id?{...c,[key]:v}:c).sort((a,b)=>a.start-b.start)});return true;}}/></Field>)}
   </div>
   <textarea key={cue.text} aria-label={t('graphics.captionText')} defaultValue={cue.text} className="w-full bg-gray-800 min-h-20 p-2" maxLength={4000} onBlur={e=>{if(e.target.value.trim())update({...caption,cues:caption.cues.map(c=>c.id===cue.id?{...c,text:e.target.value}:c)});}}/>
   <div className="gfx-actions"><button className="timeline-tool" onClick={()=>useProjectStore.getState().setPlayheadPosition(cue.start)}>{t('graphics.jump')}</button><button className="timeline-tool" onClick={()=>update({...caption,cues:caption.cues.filter(c=>c.id!==cue.id)})}>{t('timeline.delete')}</button></div>
  </div>)}</div>
  {error&&<p role="alert" className="text-amber-300">{error}</p>}
 </fieldset>;
}

function TitleTemplateAdder({time,onAdd,presets,onDeletePreset}:{time:number;onAdd:(clips:GraphicClip[])=>void;presets:TitlePreset[];onDeletePreset:(id:string)=>void}){
 const {t}=useTranslation();
 const [installed,setInstalled]=useState<TitleTemplate[]>([]);
 const [template,setTemplate]=useState('lower-third'),[name,setName]=useState(''),[role,setRole]=useState('');
 const [motion,setMotion]=useState<TitleMotion>('left-right'),[duration,setDuration]=useState(6),[error,setError]=useState(''),[status,setStatus]=useState('');
 const presetOptions=presets.map(presetTemplate);
 const templates=[...TITLE_TEMPLATES,...presetOptions,...installed.filter(item=>!TITLE_TEMPLATES.some(built=>built.id===item.id)&&!presetOptions.some(preset=>preset.id===item.id))];
 const selected=templates.find(item=>item.id===template)??TITLE_TEMPLATES[0];
 const refresh=async()=>{if(!('__TAURI_INTERNALS__' in window))return;const {invoke}=await import('@tauri-apps/api/core');setInstalled(await invoke<TitleTemplate[]>('title_templates'));};
 useEffect(()=>{if(!('__TAURI_INTERNALS__' in window))return;let live=true;void import('@tauri-apps/api/core').then(({invoke})=>invoke<TitleTemplate[]>('title_templates')).then(list=>{if(live)setInstalled(list);}).catch(()=>{});return()=>{live=false;};},[]);
 const add=async()=>{try{if(!selected)throw new Error('Unknown title template');const clips=renderTitleClips(selected,{name,role},time,duration,selected.composition?'none':motion);await rememberResources(clips.flatMap(clip=>clip.path?[clip.path]:[]),false);onAdd(clips);setError('');setStatus('');}catch(e){setError(String(e));}};
 const install=async()=>{try{const path=await open({directory:true,multiple:false,title:t('graphics.installTemplate')});if(typeof path!=='string')return;const {invoke}=await import('@tauri-apps/api/core');await invoke<string>('title_install',{input:path});await refresh();setStatus(t('graphics.templateInstalled'));setError('');}catch(e){setError(String(e));}};
 const importTitles=async()=>{try{const path=await open({filters:[{name:'Titles',extensions:['json','csv']}]});if(typeof path!=='string')return;const text=await readTextFile(path);const items=path.toLowerCase().endsWith('.csv')?parseTitleCsv(text):(()=>{const parsed=JSON.parse(text);return Array.isArray(parsed)?parsed:parsed.titles;})();if(!Array.isArray(items)||!items.length)throw new Error('No title instances');const clips:GraphicClip[]=[];for(const item of items){const chosen=templates.find(candidate=>candidate.id===item.template);if(!chosen)throw new Error(`Unknown title template ${item.template}`);const chosenMotion=((item.motion as TitleMotion|undefined)??chosen.defaultMotion);clips.push(...renderTitleClips(chosen,{name:String(item.name??''),role:String(item.role??''),...(item.style&&typeof item.style==='object'?{style:item.style}:{}),...(item.x!==undefined&&Number.isFinite(Number(item.x))?{x:Number(item.x)}:{}),...(item.y!==undefined&&Number.isFinite(Number(item.y))?{y:Number(item.y)}:{})},Number(item.start),Number(item.duration)||chosen.defaultDuration,chosen.composition?'none':chosenMotion));}await rememberResources(clips.flatMap(clip=>clip.path?[clip.path]:[]),false);onAdd(clips);setStatus(t('graphics.titlesImported',{count:items.length}));setError('');}catch(e){setError(String(e));}};
 return <Section title={t('graphics.addGraphic')}>
  <div className="gfx-grid">
   <Field label={t('graphics.template')} className="gfx-span-2">
    <select value={selected?.id??''} onChange={e=>{const next=e.target.value;setTemplate(next);const found=templates.find(item=>item.id===next);if(found){setDuration(found.defaultDuration);setMotion(found.defaultMotion);}}}>
     <optgroup label={t('graphics.builtins')}>{TITLE_TEMPLATES.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>
     {presetOptions.length>0&&<optgroup label={t('graphics.myPresets')}>{presetOptions.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>}
     {installed.length>0&&<optgroup label={t('graphics.installed')}>{installed.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>}
    </select>
    {selected?.description&&<span className="gfx-help">{selected.description}</span>}
    {selected?.composition&&<span className="gfx-help">{t('graphics.presetMotion')}</span>}
   </Field>
   <Field label={t('graphics.name')} className="gfx-span-2"><input value={name} onChange={e=>setName(e.target.value)} placeholder={t('graphics.namePlaceholder')}/></Field>
   <Field label={t('graphics.role')} className="gfx-span-2"><input value={role} onChange={e=>setRole(e.target.value)} placeholder={t('graphics.rolePlaceholder')}/></Field>
   {!selected?.composition&&<Field label={t('graphics.motion')}><select value={motion} onChange={e=>setMotion(e.target.value as TitleMotion)}>{(['left-right','right-left','fade','none'] as const).map(kind=><option key={kind} value={kind}>{t(`graphics.motion_${kind}`)}</option>)}</select></Field>}
   <Field label={t('graphics.duration')}><NumberField width="w-full" label={t('graphics.duration')} value={duration} min={.5} max={600} step={.1} onCommit={value=>{setDuration(value);return true;}}/></Field>
  </div>
  <button className="gfx-primary" onClick={()=>void add()} disabled={time<0}><Plus/>{t('graphics.insert')}</button>
  <details className="gfx-details">
   <summary>{t('graphics.manageTemplates')}</summary>
   <div className="gfx-actions"><button className="timeline-tool" onClick={()=>void install()}>{t('graphics.installTemplate')}</button><button className="timeline-tool" onClick={()=>void importTitles()}>{t('graphics.importTitles')}</button></div>
   {presets.length>0&&<div className="gfx-preset-list">{presets.map(preset=><div key={preset.id} className="gfx-preset-row"><span className="truncate">{preset.name}</span><IconButton label={`${t('timeline.delete')}: ${preset.name}`} danger onClick={()=>onDeletePreset(preset.id)}><Trash2 size={15}/></IconButton></div>)}</div>}
  </details>
  {status&&<p role="status" className="gfx-help">{status}</p>}
  {error&&<p role="alert" className="text-xs text-amber-300 break-words">{error}</p>}
 </Section>;
}

function TrackList({tracks,selected,t,onSelect,onTrack,onMove}:{tracks:GraphicTrack[];selected:string;t:(key:string)=>string;onSelect:(id:string)=>void;onTrack:(id:string,patch:Partial<{visible:boolean;locked:boolean;rippleEnabled:boolean}>)=>void;onMove:(index:number,direction:number)=>void}){
 return <div className="gfx-track-list">{tracks.map((track,index)=><div className="gfx-track" key={track.id}>
  <div className="gfx-track-head">
   <span className="truncate flex-1 font-medium">{track.name}</span>
   <IconButton label={t('picture.visible')} active={track.visible} onClick={()=>onTrack(track.id,{visible:!track.visible})}>{track.visible?<Eye size={15}/>:<EyeOff size={15}/>}</IconButton>
   <IconButton label={t('picture.locked')} active={track.locked} onClick={()=>onTrack(track.id,{locked:!track.locked})}>{track.locked?<Lock size={15}/>:<Unlock size={15}/>}</IconButton>
   <IconButton label={t('picture.rippleEnabled')} active={track.rippleEnabled} onClick={()=>onTrack(track.id,{rippleEnabled:!track.rippleEnabled})}><RefreshCw size={15}/></IconButton>
   <IconButton label={t('picture.up')} disabled={index===0} onClick={()=>onMove(index,-1)}><ChevronUp size={15}/></IconButton>
   <IconButton label={t('picture.down')} disabled={index===tracks.length-1} onClick={()=>onMove(index,1)}><ChevronDown size={15}/></IconButton>
  </div>
  {track.clips.length?<div className="gfx-clip-list">{track.clips.map(clip=><button type="button" key={clip.id} className="gfx-clip" aria-pressed={clip.id===selected} onClick={()=>onSelect(clip.id)}><span>{clip.name}</span><span className="gfx-time">{clip.startTime.toFixed(2)}–{(clip.startTime+clip.duration).toFixed(2)} s</span></button>)}</div>:<p className="gfx-empty">{t('graphics.emptyTrack')}</p>}
 </div>)}</div>;
}

function ClipInspector({clip,track,project,time,t,patchClip,onDelete,onSavePreset,canSavePreset}:{clip:GraphicClip;track:{locked:boolean};project:TimelineProject;time:number;t:(key:string)=>string;patchClip:(patch:Partial<GraphicClip>)=>void;onDelete:()=>void;onSavePreset:()=>void;canSavePreset:boolean}){
 const changePose=(key:'x'|'y'|'scale'|'rotation'|'opacity',value:number)=>{
  const composition={...clip.composition,[key]:value};
  if(composition.keyframes?.length){
   const local=Math.max(0,time-clip.startTime+(composition.keyframeOffset??0)),pose=pictureAt(graphicAsVideo(clip),time);
   composition.keyframes=[...composition.keyframes.filter(point=>Math.abs(point.time-local)>1/(project.frameRate??25)),{time:local,x:pose.x,y:pose.y,scale:pose.scale,rotation:pose.rotation,opacity:pose.opacity,[key]:value}].sort((a,b)=>a.time-b.time);
  }
  patchClip({composition});
 };
 const addKeyframe=()=>{const pose=pictureAt(graphicAsVideo(clip),time),local=time-clip.startTime+(clip.composition.keyframeOffset??0);patchClip({composition:{...clip.composition,keyframes:[...(clip.composition.keyframes??[]).filter(point=>point.time!==local),{time:local,x:pose.x,y:pose.y,scale:pose.scale,rotation:pose.rotation,opacity:pose.opacity}].sort((a,b)=>a.time-b.time)}});};
 return <fieldset disabled={track.locked} className="gfx-inspector">
  <header className="gfx-inspector-head">
   <span className="gfx-badge">{clip.type==='title'?t('graphics.title'):t('graphics.image')}</span>
   <input key={`${clip.id}-name`} aria-label={t('picture.name')} defaultValue={clip.name} className="min-w-0 flex-1" onBlur={e=>{if(e.target.value.trim())patchClip({name:e.target.value.trim()});}}/>
   <IconButton label={t('graphics.deleteGraphic')} danger onClick={onDelete}><Trash2 size={16}/></IconButton>
  </header>
  <Section title={t('graphics.timing')}><div className="gfx-grid">
   {(['startTime','duration'] as const).map(key=><Field key={key} label={t(`graphics.${key}`)}><NumberField width="w-full" label={t(`graphics.${key}`)} value={clip[key]} min={key==='duration'?1/120:0} step={1/(project.frameRate??25)} onCommit={v=>{patchClip({[key]:v});return true;}}/></Field>)}
  </div></Section>
  {clip.type==='title'&&<>
   <Section title={t('graphics.content')}><Field label={t('graphics.titleText')}><textarea key={clip.text} aria-label={t('graphics.titleText')} defaultValue={clip.text} maxLength={4000} className="min-h-24" onBlur={e=>{if(e.target.value.trim())patchClip({text:e.target.value});}}/></Field></Section>
   <Section title={t('graphics.style')}><TitleStyleFields style={clip.style??DEFAULT_TITLE} onChange={style=>patchClip({style})}/></Section>
  </>}
  {clip.type==='image'&&<p className="gfx-help break-all">{clip.path}</p>}
  <Section title={t('graphics.position')}>
   <div className="gfx-grid">
    {(['x','y','scale','rotation','opacity'] as const).map(key=><Field key={key} label={t(`picture.${key}`)}><NumberField width="w-full" label={t(`picture.${key}`)} min={key==='x'||key==='y'?-2:key==='rotation'?-180:key==='scale'?.05:0} step={key==='rotation'?1:.01} value={pictureAt(graphicAsVideo(clip),time)[key]} onCommit={v=>{changePose(key,v);return true;}}/></Field>)}
   </div>
   <div className="gfx-actions"><button className="timeline-tool" disabled={time<clip.startTime||time>clip.startTime+clip.duration} onClick={addKeyframe}>{t('picture.addKeyframe')}</button></div>
   {(clip.composition.keyframes?.length??0)>0&&<details className="gfx-details"><summary>{t('graphics.keyframes')} ({clip.composition.keyframes?.length??0})</summary>{clip.composition.keyframes?.map(point=><div className="gfx-keyframe" key={point.time}><button type="button" className="gfx-link" onClick={()=>useProjectStore.getState().setPlayheadPosition(clip.startTime+point.time-(clip.composition.keyframeOffset??0))}>{point.time.toFixed(3)} s</button><IconButton label={t('timeline.delete')} danger onClick={()=>patchClip({composition:{...clip.composition,keyframes:clip.composition.keyframes?.filter(item=>item.time!==point.time)}})}><Trash2 size={14}/></IconButton></div>)}</details>}
  </Section>
  <div className="gfx-inspector-footer"><button className="timeline-tool" disabled={!canSavePreset} onClick={onSavePreset}><Save size={16}/>{t('graphics.savePreset')}</button></div>
 </fieldset>;
}

export function GraphicControls(){
 const {t}=useTranslation(),project=useProjectStore(s=>s.project),recording=useUIStore(s=>s.timelineRecording),time=useProjectStore(s=>s.playheadPosition),[opened,setOpened]=useState(false),[tab,setTab]=useState<'graphics'|'captions'>('graphics'),[selected,setSelected]=useState(''),[error,setError]=useState(''),[extra,setExtra]=useState<'title'|'image'|'slides'>('image');
 useEffect(()=>{const edit=(e:Event)=>{const {id,caption}=(e as CustomEvent<{id:string;caption:boolean}>).detail;if(useUIStore.getState().timelineRecording)return;setSelected(id);setTab(caption?'captions':'graphics');setOpened(true);};window.addEventListener('crispaudio-graphic-edit',edit);return()=>window.removeEventListener('crispaudio-graphic-edit',edit);},[]);
 const video=project.video;if(!video)return null;
 const tracks=video.graphics??[],track=tracks.find(item=>item.clips.some(c=>c.id===selected)),clip=track?.clips.find(c=>c.id===selected);
 const update=(patch:Partial<NonNullable<TimelineProject['video']>>)=>{const state=useProjectStore.getState();if(state.project!==project||useUIStore.getState().timelineRecording)return false;const next={...state.project,video:{...video,tracks:pictureTracks(video),...patch}};if(!validGraphics(next.video))return false;useProjectStore.setState({project:{...next,duration:timelineDuration(next)}});return true;};
 const patchClip=(patch:Partial<GraphicClip>)=>track&&!track.locked?update({graphics:tracks.map(item=>item.id===track.id?{...item,clips:item.clips.map(c=>c.id===selected?{...c,...patch}:c)}:item)}):false;
 const add=(type:'title'|'image',preset:keyof typeof TITLE_PRESETS='title',path?:string,saved?:TitlePreset)=>{const id=crypto.randomUUID(),newClip:GraphicClip={id,type,name:type==='image'?path!.split(/[\\/]/).pop()!:t(`graphics.${preset}`),startTime:time,duration:4,...(type==='image'?{path}:{text:t('graphics.newTitle'),style:TITLE_PRESETS[preset]}),composition:titlePose(type==='image'?'title':preset),...(saved?{name:saved.name,text:saved.text,style:saved.style,duration:saved.duration,composition:saved.composition}:{})};
  const target=track&&!track.locked?track:tracks.find(item=>!item.locked);const next=target?tracks.map(item=>item.id===target.id?{...item,clips:[...item.clips,newClip]}:item):[{id:crypto.randomUUID(),name:t('graphics.track'),visible:true,locked:false,rippleEnabled:true,clips:[newClip]},...tracks];if(update({graphics:next}))setSelected(id);
 };
 const addClips=(clips:GraphicClip[])=>{const target=track&&!track.locked?track:tracks.find(item=>!item.locked);const next=target?tracks.map(item=>item.id===target.id?{...item,clips:[...item.clips,...clips]}:item):[{id:crypto.randomUUID(),name:t('graphics.track'),visible:true,locked:false,rippleEnabled:true,clips},...tracks];if(update({graphics:next}))setSelected(clips[0]?.id??'');};
 const addImages=(paths:string[])=>{const clips:GraphicClip[]=paths.map((path,index)=>({id:crypto.randomUUID(),type:'image',name:path.split(/[\\/]/).pop()!,startTime:time+index*4,duration:4,path,composition:titlePose('title')}));
  const target=track&&!track.locked?track:tracks.find(item=>!item.locked);const next=target?tracks.map(item=>item.id===target.id?{...item,clips:[...item.clips,...clips]}:item):[{id:crypto.randomUUID(),name:t('graphics.track'),visible:true,locked:false,rippleEnabled:true,clips},...tracks];if(update({graphics:next}))setSelected(clips[0]?.id??'');
 };
 const addArtwork=async(path:string,allPages:boolean)=>{const extension=path.split('.').pop()?.toLowerCase()??'';
  if(['svg','pptx','ppt','pdf'].includes(extension)){
   if(!('__TAURI_INTERNALS__' in window))throw new Error(t('graphics.desktopOnly'));
   const {invoke}=await import('@tauri-apps/api/core');
   const outputs=await invoke<string[]>('prepare_graphic',{input:path,width:video.width??1920,height:video.height??1200,allPages,page:1});
   addImages(outputs);
  }else addImages([path]);
 };
 const addExtra=async()=>{try{if(extra==='title')add('title','title');else{const path=await open({filters:[{name:extra==='image'?'Image':'Slides',extensions:extra==='image'?['png','jpg','jpeg','tif','tiff','svg','pptx','ppt','pdf']:['pptx','ppt','pdf']}]});if(typeof path==='string')await addArtwork(path,extra==='slides');}setError('');}catch(e){setError(String(e));}};
 const moveTrack=(index:number,direction:number)=>{const next=[...tracks];[next[index],next[index+direction]]=[next[index+direction],next[index]];update({graphics:next});};
 const patchTrack=(id:string,patch:Partial<{visible:boolean;locked:boolean;rippleEnabled:boolean}>)=>update({graphics:tracks.map(item=>item.id===id?{...item,...patch}:item)});
 const deleteClip=()=>{if(!clip)return;if(update({graphics:tracks.map(item=>({...item,clips:item.clips.filter(c=>c.id!==clip.id)}))}))setSelected('');};
 const savePreset=()=>{if(!clip||clip.type!=='title'||!clip.text||!clip.style||(video.titlePresets?.length??0)>=64)return;update({titlePresets:[...(video.titlePresets??[]),{id:crypto.randomUUID(),name:clip.name,text:clip.text,style:clip.style,duration:clip.duration,composition:clip.composition}]});};
 const deletePreset=(id:string)=>update({titlePresets:video.titlePresets?.filter(preset=>preset.id!==id)});
 const caption=video.captions;
 return <><ToolButton icon={Captions} label={t('graphics.tools')} disabled={recording} onClick={()=>setOpened(true)}/><Modal isOpen={opened} onClose={()=>setOpened(false)} title={t('graphics.tools')} widthClass="max-w-6xl">
  <div className="graphics-editor text-sm"><fieldset disabled={recording} className="space-y-4">
   <div className="gfx-tabs" role="tablist">
    <button type="button" role="tab" aria-selected={tab==='graphics'} className="gfx-tab" onClick={()=>setTab('graphics')}><Type size={16}/>{t('graphics.graphics')}</button>
    <button type="button" role="tab" aria-selected={tab==='captions'} className="gfx-tab" onClick={()=>setTab('captions')}><Captions size={16}/>{t('graphics.captions')}</button>
   </div>
   {tab==='graphics'?<div className="gfx-layout">
    <aside className="gfx-sidebar">
     <TitleTemplateAdder time={time} onAdd={addClips} presets={video.titlePresets??[]} onDeletePreset={deletePreset}/>
     <Section title={t('graphics.moreGraphics')}>
      <div className="gfx-grid">
       <Field label={t('graphics.newGraphic')}><select value={extra} onChange={e=>setExtra(e.target.value as typeof extra)}><option value="title">{t('graphics.title')}</option><option value="image">{t('graphics.image')}</option><option value="slides">{t('graphics.slides')}</option></select></Field>
       <div className="gfx-field gfx-align-end"><button className="gfx-primary" onClick={()=>void addExtra()}><ImagePlus/>{t('graphics.add')}</button></div>
      </div>
     </Section>
     <Section title={t('graphics.layers')}><TrackList tracks={tracks} selected={selected} t={t} onSelect={id=>{setSelected(id);const chosen=tracks.find(item=>item.clips.some(c=>c.id===id))?.clips.find(c=>c.id===id);if(chosen)useProjectStore.getState().setPlayheadPosition(chosen.startTime);}} onTrack={patchTrack} onMove={moveTrack}/></Section>
    </aside>
    <main className="gfx-main">{clip&&track?<ClipInspector clip={clip} track={track} project={project} time={time} t={t} patchClip={patchClip} onDelete={deleteClip} onSavePreset={savePreset} canSavePreset={(video.titlePresets?.length??0)<64}/>:<div className="gfx-empty-state"><ImagePlus size={28}/><p>{t('graphics.noSelection')}</p></div>}</main>
   </div>:caption?<div className="gfx-caption-pane"><CaptionEditor caption={caption} update={captions=>update({captions})}/></div>:<div className="gfx-empty-state"><Captions size={28}/><button className="gfx-primary" onClick={()=>update({captions:{id:crypto.randomUUID(),name:t('graphics.captions'),visible:true,locked:false,rippleEnabled:true,burnIn:false,style:TITLE_PRESETS.caption,cues:[]}})}><Plus/>{t('graphics.addCaptions')}</button></div>}
   {error&&<p role="alert" className="text-amber-300">{error}</p>}
  </fieldset></div>
 </Modal></>;
}
