import {createRoot} from 'react-dom/client';
import i18n from '../../i18n';
import type {VerifyPcm} from '../../lib/pcmLinks';
import type {AudioSource} from '../../types/audio';
import {PcmRelink} from './PcmRelink';

/** Opening a project and recovering an arrangement share this picker.
 * Each file selection gets its own user gesture, including after a retry. */
export function requestPcmRelink(name: string, parent: AbortSignal, verify: VerifyPcm, otiozMember?: string): Promise<AudioSource> {
  parent.throwIfAborted();
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const controller = new AbortController();
  const {signal} = controller;
  return new Promise<AudioSource>((resolve, reject) => {
    function cancel() { finish(); }
    function finish(source?: AudioSource) {
      if (signal.aborted) return;
      controller.abort();
      parent.removeEventListener('abort', cancel);
      if (source) resolve(source);
      else reject(parent.aborted ? parent.reason : new Error(i18n.t('pcmRegion.missing', {name})));
    }
    parent.addEventListener('abort', cancel, {once: true});
    root.render(<PcmRelink name={name} signal={signal} verify={verify} otiozMember={otiozMember} finish={finish}/>);
  }).finally(() => {
    root.unmount();
    host.remove();
  });
}
