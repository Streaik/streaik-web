import { useId } from 'react';
import { googleSpeechVoices } from './googleSpeech';
import type { GoogleSingleSpeech } from './googleSpeech';
import { useAppTranslation } from './i18n';

export function GoogleSpeechFields({ value, onChange, presets = googleSpeechVoices }: {
  value: GoogleSingleSpeech; onChange: (value: GoogleSingleSpeech) => void; presets?: readonly string[];
}) {
  const { t } = useAppTranslation();
  const id = useId();
  return <div className="image-settings-fields">
    <label><span>{t('Voice')}</span><input list={id} maxLength={200} placeholder={t('Default')} value={value.voice ?? ''}
      onChange={event => onChange({ ...value, voice: event.currentTarget.value })} />
      <datalist id={id}>{presets.map(voice => <option key={voice} value={voice} />)}</datalist></label>
    <label><span>{t('Language')}</span><input maxLength={35} placeholder={t('Default')} value={value.language ?? ''}
      onChange={event => onChange({ ...value, language: event.currentTarget.value })} /></label>
  </div>;
}
