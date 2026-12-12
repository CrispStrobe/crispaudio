import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import type {processingReview} from '../../lib/interchange/processingReview';
import type {OtiozReview} from './OtiozControls';

const rows = 8;

export function ProcessingReview({analysis, rendered, selected, disabled, onChange, note}: {
  analysis: ReturnType<typeof processingReview>; rendered?: OtiozReview['renders']; selected: boolean;
  note: string; disabled: boolean; onChange: (selected: boolean) => void;
}) {
  const {t} = useTranslation();
  const [first, setFirst] = useState(0);
  const {findings, canRender, block} = analysis;
  if (!findings.length && !canRender) return null;
  return <div className="space-y-2 rounded border border-gray-700 p-2">
    <details>
      <summary className="min-h-11 cursor-pointer content-center">
        {t(rendered ? 'otio.beforeRender' : 'otio.processingReview', {count: findings.length})}
      </summary>
      <ol className="list-decimal space-y-1 pl-6 text-sm" start={first + 1}>
        {findings.slice(first, first + rows).map((item, i) => <li className="break-words" key={i}>
          {[item.track && t('otio.processingLocation', {track: item.track}),
            item.clip && 'Clip ' + item.clip, item.detail, t('otio.processing.' + item.status)].filter(Boolean).join(' · ')}
        </li>)}
      </ol>
      {findings.length > rows && <div className="flex items-center justify-between">
        <button type="button" className="timeline-tool" disabled={!first}
          onClick={() => setFirst(first - rows)}>{t('otio.previous')}</button>
        {first + 1}–{Math.min(first + rows, findings.length)} / {findings.length}
        <button type="button" className="timeline-tool" disabled={first + rows >= findings.length}
          onClick={() => setFirst(first + rows)}>{t('otio.next')}</button>
      </div>}
    </details>
    {canRender && (block ? <p className="text-amber-200">{t(block)}</p> : <>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={selected} disabled={disabled}
          onChange={e => onChange(e.target.checked)}/>{t('otio.selective')}
      </label>
      <p className="break-words text-sm text-gray-300">{note}</p>
    </>)}
    {rendered && <ul className="max-h-44 overflow-auto text-sm tabular-nums" tabIndex={0}>
      {rendered.items.map(r => <li key={r.file} className="break-all">{r.file} · {t('otio.render.' + r.mode)}
        {' · '}{t('otio.renderTail', {frames: r.tailFrames, tracks: r.inputs.map(t => t.track).join(', ')})}
        {r.paddingFrames && <> · {t('otio.renderPadding', {frames: r.paddingFrames})}</>}
      </li>)}
    </ul>}
  </div>;
}
