import type { TranscriptCue } from '../types/audio';
function clock(value:string):number {
  const parts=value.trim().replace(',','.').split(':').map(Number);
  return parts.reduce((total,n)=>total*60+n,0);
}
// Decode only WebVTT cue payloads. Parsing a block or re-decoding a
// replacement could turn literal dialogue into a timestamp or markup.
const vttEscapes = {amp: '&', lt: '<', gt: '>', lrm: '\u200e', rlm: '\u200f', nbsp: '\u00a0'};
function decodeVtt(text: string) {
  return text.replace(/&(amp|lt|gt|lrm|rlm|nbsp);/g, (_, name: keyof typeof vttEscapes) => vttEscapes[name]);
}

export function parseTranscript(text:string,offset=0):TranscriptCue[]{
  let cues: Omit<TranscriptCue,'id'>[];
  if(text.trim().startsWith('{')||text.trim().startsWith('[')){
    const doc=JSON.parse(text);offset+=Number(doc.crispaudioOffset??0);const segments=Array.isArray(doc)?doc:doc.segments??doc.cues??doc.transcript??doc.transcription;
    if(!Array.isArray(segments))throw new Error('Expected timed segments in JSON');
    const timing=(c:Record<string,unknown>)=>{const o=c.offsets as {from:number;to:number}|undefined;return {start:o?Number(o.from)/1000:Number(c.start??c.startTime),end:o?Number(o.to)/1000:Number(c.end??c.endTime)};};
    cues=segments.map(c=>({...timing(c),text:String(c.text??''),...(typeof c.speaker==='string'?{speaker:c.speaker}:{}),...(Array.isArray(c.words)?{words:c.words.map((w:Record<string,unknown>)=>({...timing(w),id:crypto.randomUUID(),text:String(w.text??w.word??'')}))}:{})}));
  }else{
    const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const vtt = /^WEBVTT(?:[ \t\n]|$)/.test(source);
    cues = source.split(/\n[ \t]*\n/).flatMap(block => {
      // One final line terminator belongs to the file, not to the dialogue.
      const lines = block.replace(/\n$/, '').split('\n');
      const at = lines.findIndex(line => line.includes('-->'));
      if (at < 0) return [];
      const [a, b] = lines[at].split('-->');
      const payload = lines.slice(at + 1).join('\n');
      return [{start: clock(a), end: clock(b.trim().split(/\s/)[0]), text: vtt ? decodeVtt(payload) : payload}];
    });
  }
  if(!Number.isFinite(offset)||!cues.length||cues.some(c=>!Number.isFinite(c.start)||!Number.isFinite(c.end)||c.end<=c.start||c.start+offset<0||!c.text.trim()))throw new Error('Invalid timed transcript');
  for(const c of cues)if(c.words?.some(w=>!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.end<=w.start||w.start<c.start-.02||w.end>c.end+.02||!w.text.trim()))throw new Error('Invalid word timestamps');
  for(const c of cues)if(c.words?.some((w,i)=>i>0&&w.start<c.words![i-1].start))throw new Error('Unordered word timestamps');
  return cues.map(c=>({...c,id:crypto.randomUUID(),start:c.start+offset,end:c.end+offset,words:c.words?.map(w=>({...w,start:w.start+offset,end:w.end+offset}))})).sort((a,b)=>a.start-b.start);
}

function milliseconds(time: number) {
  return Math.round(time * 1000);
}

/** Format timing independently from dialogue. Frame-accurate interchange
 * supplies a rational millisecond conversion for its reviewed endpoints. */
export function subtitleBlock(
  {start, end, text}: Pick<TranscriptCue, 'start' | 'end' | 'text'>, index: number,
  format: 'srt' | 'vtt', toMillis = milliseconds,
): string {
  const vtt = format === 'vtt';
  function timestamp(time: number) {
    const ms = toMillis(time);
    const hms = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60];
    return hms.map(n => String(n).padStart(2, '0')).join(':') + (vtt ? '.' : ',') + String(ms % 1000).padStart(3, '0');
  }
  const payload = vtt ? text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') : text;
  return String(index + 1) + '\n' + timestamp(start) + ' --> ' + timestamp(end) + '\n' + payload + '\n';
}

export function transcriptSrt(cues: TranscriptCue[]): string {
  return cues.map((cue, i) => subtitleBlock(cue, i, 'srt')).join('\n');
}

export async function saveText(text:string,name:string,extension:string){
  if('__TAURI_INTERNALS__' in window){const {save}=await import('@tauri-apps/plugin-dialog'),{writeTextFile}=await import('@tauri-apps/plugin-fs');const path=await save({defaultPath:`${name}.${extension}`,filters:[{name:extension.toUpperCase(),extensions:[extension]}]});if(path)await writeTextFile(path,text);}
  else{const url=URL.createObjectURL(new Blob([text],{type:'text/plain'})),a=document.createElement('a');a.href=url;a.download=`${name}.${extension}`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
