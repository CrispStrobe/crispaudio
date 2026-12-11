import {useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type {VerifyPcm} from '../../lib/pcmLinks';
import type {AudioSource} from '../../types/audio';
import {Modal} from '../common/Modal';

type Props = {
  name: string;
  signal: AbortSignal;
  verify: VerifyPcm;
  otiozMember?: string;
  finish: (source?: AudioSource) => void;
};

export function PcmRelink({name, signal, verify, otiozMember, finish}: Props) {
  const {t} = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState('');
  async function choose(file: File) {
    if (signal.aborted || progress !== undefined) return;
    setProgress(0);
    setError('');
    try {
      const source = await verify(file, signal, setProgress);
      if (!signal.aborted) finish(source);
    } catch (error) {
      if (!signal.aborted) {
        setError(error instanceof Error && error.message === 'pcmRegion.noIdentity'
          ? t('pcmRegion.noIdentity') : t('pcmRegion.mismatch', {name}));
        setProgress(undefined);
      }
    }
  }
  return <Modal isOpen title={t('workspace.relink')} onClose={() => finish()} initialFocusRef={input}>
    <div className="space-y-3 text-sm text-gray-200 break-words">
      <label className="block">{otiozMember
        ? t('pcmRegion.relinkOtioz', {name, member: otiozMember}) : t('pcmRegion.relink', {name})}
        <input ref={input} type="file" accept={(otiozMember ? '.otioz,' : '') + '.wav,.wave,.rf64,.bwf,audio/wav'}
          className="block w-full my-3 file:mr-3 file:p-2 file:rounded file:bg-indigo-600 file:text-white"
          disabled={progress !== undefined} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void choose(file);
          }}/>
      </label>
      {progress !== undefined && <label className="block" role="status">{t('pcmRegion.verifying', {name})}
        <progress className="block w-full" value={progress}/>
      </label>}
      {error && <p role="alert" className="text-amber-300">{error}</p>}
      <button className="timeline-tool" onClick={() => finish()}>{t('common.cancel')}</button>
    </div>
  </Modal>;
}
