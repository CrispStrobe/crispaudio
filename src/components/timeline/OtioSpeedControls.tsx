import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import type {AudioSource} from '../../types/audio';
import {maxPictureSpan} from '../../lib/interchange/otioPictureLimits';
import type {pictureSpeedReport} from '../../lib/interchange/otioPictureSpeed';
import {frameRateLabel} from '../../lib/interchange/projectClock';
import type {speedReport} from '../../lib/interchange/otioSpeed';

export function SpeedReview({items, pictures = [], disabled, checked, onChange}: {
  pictures?: ReturnType<typeof pictureSpeedReport>;
  items: ReturnType<typeof speedReport>; disabled: boolean; checked: boolean; onChange: (value: boolean) => void;
}) {
  const {t, i18n} = useTranslation();
  const scan = pictures.reduce((sum, shot) => sum + shot.offset + shot.input, 0);
  return <div className="space-y-1 rounded border border-gray-700 p-2">
    {items.length > 0 && <p>{t('otio.speedHelp')}</p>}
    {pictures.length > 0 && <p>{t('otio.pictureSpeedHelp')}</p>}
    {pictures.some(shot => shot.speed < 0) && <p>{t('otio.pictureReverseHelp')}</p>}
    {pictures.some(shot => shot.offset + shot.input > maxPictureSpan) &&
      <p>{t('otio.pictureScan', {frames: scan.toLocaleString(i18n.language)})}</p>}
    <ul className="max-h-40 space-y-1 overflow-y-auto break-words text-xs tabular-nums" tabIndex={0}>
      {pictures.map((item, i) => <li key={'v' + i}>{item.track} · {item.clip} · {item.speed === 0
        ? t('otio.freezeFrame') : item.speed < 0
          ? t('otio.pictureReverse', {speed: Math.abs(item.speed).toLocaleString(i18n.language, {maximumFractionDigits: 8})})
          : item.speed + '×'}
        <p className="text-gray-300">{t(item.speed < 0 ? 'otio.pictureReverseFrames' : 'otio.pictureSpeedFrames', {...item,
          frameRate: frameRateLabel(item.frameRate), startTime: item.startTime.toFixed(6)})}</p>
      </li>)}
      {items.map((item, i) => <li key={i}>{item.track} · {item.clip} · {item.speed}×
        <p className="text-gray-300">{t('otio.speedFrames', {...item, startTime: item.startTime.toFixed(6)})}</p>
      </li>)}
    </ul>
    <label className="flex min-h-11 items-center gap-2">
      <input type="checkbox" disabled={disabled} checked={checked} onChange={e => onChange(e.target.checked)}/>
      {t(pictures.some(p => p.speed === 0) ? 'otio.allowFreeze' : 'otio.allowSpeed')}
    </label>
  </div>;
}

export function RenderedWavs({assets, signal, disabled, setBusy, onError}: {
  assets: AudioSource[]; signal: AbortSignal; disabled: boolean;
  setBusy: (busy: boolean) => void; onError: () => void;
}) {
  const {t} = useTranslation();
  const [saving, setSaving] = useState('');
  async function download(asset: AudioSource) {
    setBusy(true);
    setSaving(asset.id);
    try {
      const {encodeSourceBufferWav, downloadWavFile} = await import('../../lib/wavExport');
      if (!asset.buffer) throw new Error('pcmRegion.residentOnly');
      const blob = await encodeSourceBufferWav(asset.buffer, signal);
      signal.throwIfAborted();
      const name = asset.name.replace(/[\\/<>:"|?*]/g, '_').slice(0, 120);
      await downloadWavFile(blob, name.toLowerCase().endsWith('.wav') ? name : name + '.wav');
    } catch {
      if (!signal.aborted) onError();
    } finally {
      if (!signal.aborted) {
        setSaving('');
        setBusy(false);
      }
    }
  }
  return <details>
    <summary className="min-h-11 cursor-pointer content-center">{t('otio.speedWavs', {total: assets.length})}</summary>
    <p className="text-xs text-gray-300">{t('otio.speedRelink')}</p>
    <ul className="max-h-52 overflow-y-auto">
      {assets.map(asset => <li key={asset.id}>
        <button className="timeline-tool max-w-full break-all" disabled={disabled}
          onClick={() => void download(asset)}>
          {saving === asset.id ? t('otio.speedSaving') : asset.name}
        </button>
      </li>)}
    </ul>
  </details>;
}
