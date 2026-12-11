import {useId} from 'react';
import {useTranslation} from 'react-i18next';
import type {AafLevels} from '../../lib/interchange/aaf';

export function AafLevelOptions({value = 'separate', disabled, onChange}: {
  value?: AafLevels;
  disabled: boolean;
  onChange: (mode: AafLevels) => void;
}) {
  const {t} = useTranslation();
  const group = useId();
  return <fieldset className="min-w-0" disabled={disabled}>
    <legend className="font-medium">{t('otio.aafLevels')}</legend>
    {(['separate', 'combined', 'dry'] as const).map(mode =>
      <label key={mode} className="flex min-h-11 items-center gap-2">
        <input type="radio" name={group} checked={value === mode} onChange={() => onChange(mode)}/>
        {t({separate: 'otio.aafSeparate', combined: 'otio.aafCombined', dry: 'otio.aafDry'}[mode])}
      </label>)}
  </fieldset>;
}
