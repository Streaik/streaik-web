import { isRealtimeOnlySpeechModel, speechFormats } from '@streaik/gateway';
import type { CatalogModel } from '@streaik/gateway';
import { Button, Switch } from '@streaik/themes';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { providerName } from './aiCatalog';
import { ChatIcon } from './ChatIcon';
import { DialogTabs } from './DialogTabs';
import { googleSpeechVoices } from './googleSpeech';
import type { GoogleSpeaker } from './googleSpeech';
import { GoogleSpeechFields } from './GoogleSpeechFields';
import { useAppTranslation } from './i18n';
import { defaultSpeechPreferences, normalizeSpeechPreferences, speechFieldContainer, speechProviderFields } from './speechPreferences';
import { commonProviderForm, soynadeSpeakers } from './providerForms';
import type { FormSchema } from './providerForms';
import type { OptionsEditor } from './providerChat/fields';
import { ProviderSchemaEditor } from './ProviderSchemaEditor';
import { JassieBeatSpeechForm } from './JassieBeatSpeechForm';
import { nativeObject } from './providerChat/settings';
import type { NativeSpeechOptions, SpeechPreferences, SpeechRoute } from './speechPreferences';

const voices = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];

function SoynadeFields({ schema, value, onChange, language }: OptionsEditor & { schema: FormSchema; language?: string }) {
  const voices = (selected: unknown) => soynadeSpeakers(schema, selected ?? language);
  const properties = { ...schema.properties, reference_voice: { ...schema.properties?.reference_voice, enum: voices(value.language) } };
  return <ProviderSchemaEditor schema={{ ...schema, properties }} value={value} onChange={next => {
    if (next.language !== value.language && next.reference_voice && !voices(next.language)?.includes(next.reference_voice)) {
      const { reference_voice, ...rest } = next;
      onChange(rest);
    } else onChange(next);
  }} />;
}

function GoogleSpeakerFields({ speakers, names, onChange }: {
  speakers: GoogleSpeaker[]; names: readonly string[]; onChange: (speakers: GoogleSpeaker[]) => void;
}) {
  const { t } = useAppTranslation();
  const update = (index: number, value: Partial<GoogleSpeaker>) => onChange(speakers.map((row, i) => i === index ? { ...row, ...value } : row));
  return <div className="speech-fields">
    {speakers.map(({ speaker, voice }, index) => <div key={index} className="image-settings-fields speech-speaker-row" role="group" aria-label={t('Speaker {{number}}', { number: index + 1 })}>
      <label><span>{t('Speaker')}</span><input required maxLength={128} value={speaker} onChange={event => update(index, { speaker: event.currentTarget.value })} /></label>
      <label><span>{t('Voice')}</span><select required value={voice} onChange={event => update(index, { voice: event.currentTarget.value })}>
        {googleSpeechVoices.map(option => <option key={option} value={option}>{option}</option>)}
      </select></label>
      <Button type="button" variant="subtle" aria-label={t('Remove speaker')} title={t('Remove speaker')}
        onClick={() => onChange(speakers.filter((_, i) => i !== index))}><ChatIcon name="close" /></Button>
    </div>)}
    {speakers.length < 2 && <Button type="button" variant="subtle" onClick={() => onChange([...speakers, {
      speaker: names.find(name => !speakers.some(row => row.speaker === name)) ?? '', voice: speakers.length ? 'Kore' : 'Puck',
    }])}>{t('Add speaker')}</Button>}
  </div>;
}

function SpeechFields({ options, onChange, compatible, realtimeOnly, palabra }: {
  options: NativeSpeechOptions & { language?: string }; onChange: (value: typeof options) => void; compatible?: boolean;
  realtimeOnly?: boolean; palabra?: boolean;
}) {
  const { t } = useAppTranslation();
  const [custom, setCustom] = useState(() => !!options.voice && !voices.includes(options.voice));
  return <div className="speech-fields">
    {!palabra && <div className="image-settings-fields speech-option-row">
    <label><span>{t('Speed')}</span><input type="number" placeholder="1" min={compatible ? 0.25 : 0.5} max={realtimeOnly ? 1.5 : compatible ? 4 : 2} step="0.01"
      value={options.speed ?? ''} onChange={event => {
        const speed = event.currentTarget.valueAsNumber;
        onChange({ ...options, speed: Number.isFinite(speed) ? speed : undefined });
      }} /></label>
    {!realtimeOnly && <label><span>{t('Format')}</span><select value={options.outputFormat ?? ''}
      onChange={event => onChange({ ...options, outputFormat: event.currentTarget.value || undefined })}>
      <option value="">{t('Default')}</option>{speechFormats.map(format => <option key={format} value={format}>{format.toUpperCase()}</option>)}
    </select></label>}
    </div>}
    <div className="image-settings-fields speech-option-row">
    {compatible ? <>
      <label><span>{t('Voice')}</span><select value={custom ? 'custom' : options.voice ?? ''} onChange={event => {
        const value = event.currentTarget.value;
        setCustom(value === 'custom');
        onChange({ ...options, voice: value && value !== 'custom' ? value : undefined });
      }}><option value="">{t('Default')}</option>{voices.map(voice => <option key={voice} value={voice}>{voice}</option>)}
        <option value="custom">{t('Custom')}</option></select></label>
      {custom && <label><span>{t('Custom voice')}</span><input required maxLength={200} value={options.voice ?? ''}
        onChange={event => onChange({ ...options, voice: event.currentTarget.value })} /></label>}
    </> : <label><span>{t('Voice')}</span><input maxLength={200} value={options.voice ?? ''}
      onChange={event => onChange({ ...options, voice: event.currentTarget.value })} /></label>}
    {!compatible && (!realtimeOnly || palabra) && <label><span>{t('Language')}</span><input maxLength={35} value={options.language ?? ''}
      onChange={event => onChange({ ...options, language: event.currentTarget.value })} /></label>}
    {!palabra && <label className="speech-instructions"><span>{t('Instructions')}</span><textarea rows={3} maxLength={4096} value={options.instructions ?? ''}
      onChange={event => onChange({ ...options, instructions: event.currentTarget.value })} /></label>}
    </div>
  </div>;
}

export function SpeechSettingsDialog({ route, models, initial, transcriptNames, onSave, onClose }: {
  route: SpeechRoute; models: readonly CatalogModel[]; initial: SpeechPreferences;
  transcriptNames: readonly string[];
  onSave: (value: SpeechPreferences) => void; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  const [value, setValue] = useState(() => normalizeSpeechPreferences(initial));
  const [tab, setTab] = useState('general');
  const [reset, setReset] = useState(0);
  const [issue, setIssue] = useState('');
  const native = route === '/v1/audio/speech';
  const realtimeOnly = route === 'websocket' && models.length > 0 && models.every(model => isRealtimeOnlySpeechModel(model.id));
  const forms = new Map([...new Set(models.map(({ provider }) => provider))].flatMap(provider => {
    const form = commonProviderForm(models.filter(model => model.provider === provider), 'speech', route);
    return form ? [[provider, form] as const] : [];
  }));
  const palabra = realtimeOnly && forms.size === 1 && forms.has('palabraai');
  const providers = [...forms.keys()].filter(provider => provider !== 'openai' || !native && !realtimeOnly)
    .filter(provider => provider !== 'palabraai' || !palabra);
  const tabs = [['general', t('General'), 'settings'] as const, ...providers.map(provider => [provider, providerName(provider)] as const)];
  const active = tabs.some(([key]) => key === tab) ? tab : 'general';
  return <dialog ref={dialog} className="chat-settings chat-tools-dialog image-settings-dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault();
      const next = normalizeSpeechPreferences(value);
      const speakers = next.googleSpeakers ?? [];
      if (speakers.length !== (value.googleSpeakers?.length ?? 0) || new Set(speakers.map(row => row.speaker)).size !== speakers.length) {
        setTab('google'); setIssue('Enter a different name for each speaker.'); return;
      }
      onSave(next); dialog.current?.close();
    }}>
      <header className="chat-settings-header">
        <h2 id={`${id}-title`}>{t('Speech settings')}</h2>
        <Button type="button" className="chat-close" variant="subtle" aria-label={t('Close')} onClick={() => dialog.current?.close()}><ChatIcon name="close" /></Button>
      </header>
      <DialogTabs id={id} label={t('Speech settings sections')} tabs={tabs} value={active} onChange={setTab} />
      {tabs.map(([key]) => <div key={key} role="tabpanel" id={`${id}-${key}-panel`} aria-labelledby={`${id}-${key}-tab`}
        hidden={key !== active} onInvalid={() => setTab(key)}>
        <section className="chat-tool-card">
          {key === 'general' ? <SpeechFields key={`${route}:${reset}`} options={native ? value.native : value.general} compatible={native} realtimeOnly={realtimeOnly} palabra={palabra}
            onChange={options => setValue(current => ({ ...current, [native ? 'native' : 'general']: options }))} />
          : key === 'openai' ? <SpeechFields key={reset} options={value.native} compatible
              onChange={native => setValue(current => ({ ...current, native }))} />
          : key === 'google' ? <div className="speech-fields">
              <GoogleSpeechFields value={value.googleSpeech ?? {}} onChange={googleSpeech => setValue(current => ({ ...current, googleSpeech }))} />
              <GoogleSpeakerFields speakers={value.googleSpeakers ?? []} names={transcriptNames}
                onChange={googleSpeakers => { setIssue(''); setValue(current => ({ ...current, googleSpeakers })); }} />
            </div>
           : forms.get(key)?.id === 'forms/jassieai/speech/model/jassie-beat.json'
             ? <JassieBeatSpeechForm key={reset} value={value.providers[key] ?? {}}
               onChange={options => setValue(current => ({ ...current, providers: { ...current.providers, [key]: options } }))} />
            : key === 'soynade' ? <SoynadeFields key={reset} schema={forms.get(key)!.schema} value={value.providers[key] ?? {}}
              language={native ? undefined : value.general.language}
              onChange={options => setValue(current => ({ ...current, providers: { ...current.providers, [key]: options } }))} />
            : Object.hasOwn(speechProviderFields, key) ? <div className="image-settings-fields">{speechProviderFields[key].map(field => {
            const branch = speechFieldContainer(key) ?? (key === 'speko' && field.key !== 'workload' ? 'intent' : undefined);
            const properties = forms.get(key)?.schema.properties;
            if (!(branch ? properties?.[branch]?.properties?.[field.key] : properties?.[field.key])) return null;
            const read = (options?: typeof value.providers[string]) => branch ? nativeObject(options?.[branch]) : options;
            const stored = read(value.providers[key])?.[field.key];
            const option = key === 'mayaresearch' && field.key === 'sample_rate' && typeof stored === 'number' ? String(stored) : stored;
            const change = (option: string | number | boolean | undefined) => setValue(current => {
              const prior = current.providers[key];
              const options = { ...read(prior), [field.key]: option };
              return { ...current, providers: { ...current.providers, [key]: branch ? { ...prior, [branch]: options } : options } };
            });
            return field.kind === 'checkbox' ? <Switch key={field.key} label={t(field.label)} checked={option === true} onCheckedChange={change} />
              : field.kind === 'choice' ? <label key={field.key}><span>{t(field.label)}</span><select value={typeof option === 'string' ? option : ''}
                onChange={event => change(event.currentTarget.value || undefined)}><option value="">{t('Default')}</option>
                {field.choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}</select></label>
              : field.kind === 'text' ? <label key={field.key}><span>{t(field.label)}</span><input maxLength={field.maxLength}
                value={typeof option === 'string' ? option : ''} onChange={event => change(event.currentTarget.value || undefined)} /></label>
              : <label key={field.key}><span>{t(field.label)}</span><input type="number" min={field.min} max={field.max} step={field.step}
                value={typeof option === 'number' ? option : ''} onChange={event => change(Number.isFinite(event.currentTarget.valueAsNumber) ? event.currentTarget.valueAsNumber : undefined)} /></label>;
          })}</div>
            : <ProviderSchemaEditor key={reset} schema={forms.get(key)!.schema} value={value.providers[key] ?? {}}
              onChange={options => setValue(current => ({ ...current, providers: { ...current.providers, [key]: options } }))} />}
        </section>
      </div>)}
      {issue && <p className="chat-attachment-notice" role="alert">{t(issue)}</p>}
      <footer className="chat-tool-footer">
        <Button type="button" variant="subtle" onClick={() => { setValue(defaultSpeechPreferences); setIssue(''); setTab('general'); setReset(value => value + 1); }}>{t('Restore defaults')}</Button>
        <Button type="button" variant="subtle" onClick={() => dialog.current?.close()}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary">{t('Save')}</Button>
      </footer>
    </form>
  </dialog>;
}
