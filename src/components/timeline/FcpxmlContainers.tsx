import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import type {CutContainer} from '../../lib/interchange/model';

const perPage = 6;

export function FcpxmlContainers({items}: {items: CutContainer[]}) {
  const {t, i18n} = useTranslation();
  const [page, setPage] = useState(0);
  const first = Math.min(page, Math.floor((items.length - 1) / perPage)) * perPage;
  const format = new Intl.NumberFormat(i18n.language, {maximumFractionDigits: 9});
  return <details className="space-y-2">
    <summary className="min-h-11 cursor-pointer content-center">{t('otio.sourceContainers', {total: items.length})}</summary>
    <p className="text-sm text-gray-300">{t('otio.containerHelp')}</p>
    <ul className="max-h-64 divide-y divide-gray-700 overflow-y-auto">
      {items.slice(first, first + perPage).map(c => <li key={c.id} className="min-w-0 [overflow-wrap:anywhere] py-2 text-sm">
        <p className="font-medium">#{c.id} · {t('otio.' + c.kind)}{c.name && ' · ' + c.name}
          {c.parent !== undefined && ' · ' + t('otio.containerParent', {id:c.parent})}</p>
        <p className="text-xs tabular-nums text-gray-300">{t('otio.containerTime', {
          start: format.format(c.startTime), end: format.format(c.startTime + c.duration),
          source: format.format(c.sourceStart),
        })}</p>
        {(c.videoAngle || c.audioAngle) && <p className="text-sm text-sky-200">
          {[c.videoAngle && t('otio.videoAngle', {id:c.videoAngle}),
            c.audioAngle && t('otio.audioAngle', {id:c.audioAngle})].filter(Boolean).join(' · ')}
        </p>}
      </li>)}
    </ul>
    {items.length > perPage && <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" className="timeline-tool" disabled={!first}
        onClick={() => setPage(first / perPage - 1)}>{t('otio.prevContainers')}</button>
      {first + 1}–{Math.min(first + perPage, items.length)} / {items.length}
      <button type="button" className="timeline-tool" disabled={first + perPage >= items.length}
        onClick={() => setPage(first / perPage + 1)}>{t('otio.nextContainers')}</button>
    </div>}
  </details>;
}
