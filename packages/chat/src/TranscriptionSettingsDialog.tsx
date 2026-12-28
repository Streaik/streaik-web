import { deepgramTranscriptionSwitches, openAITranscriptionFormats, transcriptionTimestampGranularities, usesTranscriptionWebSocket } from '@streaik/gateway';
import type { GatewayTranscriptionEndpoint, TranscriptionConfig } from '@streaik/gateway';
import { Button, Switch } from '@streaik/themes';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { providerName } from './aiCatalog';
import { ChatIcon } from './ChatIcon';
import { DialogTabs } from './DialogTabs';
import { useAppTranslation } from './i18n';
import { defaultTranscriptionProviders, liveTranscriptionDraft } from './transcriptionPreferences';
import type { TranscriptionProviderPreferences } from './transcriptionPreferences';
import { resolveProviderForm } from './providerForms';
import { ProviderSchemaEditor } from './ProviderSchemaEditor';

function configObject(value: TranscriptionConfig[string]): TranscriptionConfig {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as TranscriptionConfig : {};
}

const listValue = (value: TranscriptionConfig[string]) => Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];

function ListField({ label, value, onChange }: { label: string; value?: readonly string[]; onChange: (value?: string[]) => void }) {
  const { t } = useAppTranslation();
  const [draft, setDraft] = useState(() => value?.join('\n') ?? '');
  return <label><span>{t(label)}</span><textarea rows={3} maxLength={4000} value={draft} onChange={event => {
    const next = event.currentTarget.value;
    setDraft(next);
    const values = [...new Set(next.split(/[\n,]/).map(item => item.trim()).filter(Boolean))];
    onChange(values.length ? values : undefined);
  }} /></label>;
}

function useFields() {
  const { t } = useAppTranslation();
  return {
    text: (label: string, value: TranscriptionConfig[string], set: (value?: string) => void, maxLength = 35, placeholder?: string) =>
      <label><span>{t(label)}</span><input maxLength={maxLength} placeholder={placeholder} value={typeof value === 'string' ? value : ''}
        onChange={event => set(event.currentTarget.value || undefined)} /></label>,
    number: (label: string, value: TranscriptionConfig[string], set: (value?: number) => void, min: number, max: number, step: number) =>
      <label><span>{t(label)}</span><input type="number" min={min} max={max} step={step} value={typeof value === 'number' ? value : ''}
        onChange={event => set(Number.isFinite(event.currentTarget.valueAsNumber) ? event.currentTarget.valueAsNumber : undefined)} /></label>,
    choice: (label: string, value: TranscriptionConfig[string], choices: readonly string[], set: (value?: string) => void, defaultValue?: string) =>
      <label><span>{t(label)}</span><select value={typeof value === 'string' && choices.includes(value) ? value : ''} onChange={event => set(event.currentTarget.value || undefined)}>
        <option value="">{defaultValue ? `${t('Default')} (${defaultValue})` : t('Default')}</option>
        {choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
      </select></label>,
    toggle: (label: string, value: TranscriptionConfig[string], set: (value: boolean) => void) =>
      <Switch key={label} label={t(label)} checked={value === true} onCheckedChange={set} />,
  };
}

type FileFieldsProps = { model: string; route: GatewayTranscriptionEndpoint; options: TranscriptionConfig; set: (key: string, value: TranscriptionConfig[string]) => void };

function OpenAIFields({ model, route, options, set }: FileFieldsProps) {
  const f = useFields();
  const native = route === '/v1/audio/transcriptions';
  const formats = openAITranscriptionFormats(model);
  const diarized = model.includes('transcribe-diarize');
  const bread = model.startsWith('breadtts/');
  const timestamps = listValue(options['timestamp_granularities[]']);
  const showTimestamps = (bread || model === 'openai/whisper-1') && (!native || !options.response_format || options.response_format === 'verbose_json');
  return <>
    {!bread && f.text('Language', options.language, value => set('language', value))}
    {!bread && !diarized && f.text('Transcription prompt', options.prompt, value => set('prompt', value), 1000)}
    {!bread && !diarized && f.number('Temperature', options.temperature, value => set('temperature', value), 0, 1, 0.01)}
    {native && f.choice('Response format', options.response_format, formats, value => set('response_format', value), formats[0])}
    {showTimestamps && (native ? <div className="chat-tool-switches">
      {(['segment', 'word'] as const).map(kind => f.toggle(kind === 'word' ? 'Word timestamps' : 'Segment timestamps', timestamps.includes(kind), checked => {
        const next = checked ? [...timestamps, kind] : timestamps.filter(value => value !== kind);
        set('timestamp_granularities[]', next.length ? next : undefined);
      }))}
    </div> : f.choice('Timestamp granularity', timestamps[0], ['segment', 'word'], value => set('timestamp_granularities[]', value ? [value] : undefined), 'segment'))}
  </>;
}

function CohereFields({ model, options, set }: FileFieldsProps) {
  const f = useFields();
  const major = /^cohere\/cohere-transcribe-(\d+)\.\d+(?:[.-]|$)/i.exec(model)?.[1];
  const modern = Number(major) >= 2;
  return <>
    {f.text('Language', options.language, value => set('language', value), 4, modern ? 'auto' : undefined)}
    {f.number('Temperature', options.temperature, value => set('temperature', value), 0, 1, 0.01)}
    {modern && <>
      {f.choice('Format', options.response_format, ['json', 'verbose_json'], value => {
        set('response_format', value);
        if (value === 'json') set('timestamp_granularities', undefined);
      })}
      {f.toggle('Word timestamps', listValue(options.timestamp_granularities).includes('word'), enabled => {
        if (enabled && options.response_format === 'json') set('response_format', 'verbose_json');
        set('timestamp_granularities', enabled ? ['word'] : undefined);
      })}
      {f.choice('Mode', options.transcript_mode, ['verbatim', 'clean'], value => set('transcript_mode', value))}
    </>}
  </>;
}

const deepgramLabels = ['Detect language', 'Smart formatting', 'Punctuation', 'Identify speakers', 'Utterances', 'Numerals', 'Profanity filter', 'Opt out of model improvement'];

function DeepgramFields({ model, options, set }: FileFieldsProps) {
  const f = useFields();
  const term = model.startsWith('deepgram/nova-3') ? 'keyterm' : 'keywords';
  return <>
    {!options.detect_language && f.text('Language', options.language, value => set('language', value))}
    {f.text(term === 'keyterm' ? 'Keyterm' : 'Keywords', options[term], value => set(term, value), 1000)}
    <div className="chat-tool-switches">{deepgramTranscriptionSwitches.map((key, i) => f.toggle(deepgramLabels[i], options[key], value => set(key, value)))}</div>
  </>;
}

type OptionList = Extract<TranscriptionConfig[string], readonly unknown[]>;

function GladiaList({ label, value, onChange }: { label: string; value: OptionList; onChange: (value?: OptionList) => void }) {
  const { t } = useAppTranslation();
  const [entry, setEntry] = useState('');
  const add = () => {
    const text = entry.trim();
    if (text && !value.includes(text)) onChange([...value, text]);
    setEntry('');
  };
  return <div>
    <label><span>{t(label)}</span><input value={entry} onChange={event => setEntry(event.currentTarget.value)} onKeyDown={event => {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(); }
    }} /></label>
    <Button type="button" variant="subtle" disabled={!entry.trim()} onClick={add}>{t('Add')}</Button>
    <div className="chat-tool-switches">{value.map((item, index) => <Button key={index} type="button" variant="subtle"
      aria-label={`${t('Remove')} ${typeof item === 'string' ? item : JSON.stringify(item)}`}
      onClick={() => onChange(value.length > 1 ? value.filter((_, i) => i !== index) : undefined)}>
      {typeof item === 'string' ? item : JSON.stringify(item)} ×</Button>)}</div>
  </div>;
}

function GladiaLanguage({ options, set }: Pick<FileFieldsProps, 'options' | 'set'>) {
  const f = useFields();
  const language = configObject(options.language_config);
  return <>
    <GladiaList label="Languages" value={listValue(language.languages)} onChange={languages => set('language_config', { ...language, languages })} />
    {f.toggle('Code switching', language.code_switching, code_switching => set('language_config', { ...language, code_switching }))}
  </>;
}

function GladiaFields({ options, set }: FileFieldsProps) {
  const f = useFields();
  const vocabulary = configObject(options.custom_vocabulary_config);
  return <>
    <GladiaLanguage options={options} set={set} />
    <div className="chat-tool-switches">
      {f.toggle('Speakers', options.diarization, value => set('diarization', value))}
      {f.toggle('Custom vocabulary', options.custom_vocabulary, value => set('custom_vocabulary', value))}
    </div>
    {options.custom_vocabulary === true && <GladiaList label="Vocabulary" value={Array.isArray(vocabulary.vocabulary) ? vocabulary.vocabulary : []}
      onChange={terms => {
        const { vocabulary: _previous, ...other } = vocabulary;
        set('custom_vocabulary_config', terms ? { ...other, vocabulary: terms } : Object.keys(other).length ? other : undefined);
      }} />}
  </>;
}

function GoogleFields({ model, options, set }: FileFieldsProps) {
  const f = useFields();
  const generation = configObject(options.generation_config);
  if (model === 'google/gemini-transcribe-1') {
    const config = configObject(generation.transcription_config);
    const mode = configObject(config.mode);
    const smart = (mode.type ?? config.mode) === 'smart';
    const update = (patch: TranscriptionConfig) => set('generation_config', { ...generation, transcription_config: { ...config, ...patch } });
    return <>
      <ListField label="Language codes" value={listValue(config.language_codes)} onChange={language_codes => update({ language_codes })} />
      <ListField label="Custom vocabulary" value={listValue(config.custom_vocabulary)} onChange={custom_vocabulary => update({ custom_vocabulary })} />
      {f.choice('Transcription mode', smart ? 'smart' : mode.type ?? config.mode, ['verbatim', 'smart'], type => update({ mode: type }), 'verbatim')}
      {smart ? f.text('Source text', mode.source_text, source_text => update({ mode: { ...mode, type: 'smart', source_text } }), 65536) : <>
        {f.toggle('Word timestamps', listValue(mode.timestamp_granularities).includes('word'), enabled =>
          update({ mode: { ...mode, type: 'verbatim', timestamp_granularities: enabled ? ['word'] : undefined } }))}
        {f.toggle('Identify speakers', mode.diarization_mode === 'speaker', enabled =>
          update({ mode: { ...mode, type: 'verbatim', diarization_mode: enabled ? 'speaker' : undefined } }))}
      </>}
    </>;
  }
  return <>
    {f.number('Temperature', generation.temperature, temperature => set('generation_config', { ...generation, temperature }), 0, 2, 0.01)}
    {f.number('Max output tokens', generation.max_output_tokens, max_output_tokens => set('generation_config', { ...generation, max_output_tokens }), 1, 65536, 1)}
  </>;
}

function SpekoFields({ options, set }: FileFieldsProps) {
  const f = useFields();
  const intent = configObject(options.intent);
  const stt = configObject(options.sttOptions);
  const setIntent = (key: string) => (value?: string) => {
    const next = { ...intent, [key]: value };
    set('intent', Object.values(next).some(value => value !== undefined) ? next : undefined);
  };
  return <>
    {f.text('Language', intent.language, setIntent('language'))}
    {f.choice('Region', intent.region, ['global', 'us-east4', 'europe-west3', 'asia-southeast1'], setIntent('region'))}
    {f.choice('Optimize', intent.optimizeFor, ['balanced', 'accuracy', 'latency', 'cost'], setIntent('optimizeFor'))}
    {f.toggle('Speakers', stt.diarization, diarization => set('sttOptions', { ...stt, diarization }))}
    {f.toggle('Formatting', stt.smartFormat, smartFormat => set('sttOptions', { ...stt, smartFormat }))}
  </>;
}

function KhayaFields({ model, options, set }: FileFieldsProps) {
  const f = useFields();
  return <>
    {model === 'khayaai/speech-recognition' && f.text('Language', options.language, value => set('language', value))}
    {f.choice('Timestamps', options.timestamps, ['word', 'segment'], value => set('timestamps', value))}
  </>;
}

function NavanaFields({ options, set }: FileFieldsProps) {
  const f = useFields();
  return <>
    {f.toggle('Diagnostics', options.aux, value => set('aux', value))}
    {f.toggle('Parse numbers', options.parse_number, value => set('parse_number', value))}
  </>;
}

const fileOverrides: Partial<Record<string, React.ComponentType<FileFieldsProps>>> = {
  'forms/openai/transcription.json': OpenAIFields,
  'forms/openai/transcription/model/whisper-1.json': OpenAIFields,
  'forms/openai/transcription/model/gpt-4o-transcribe-diarize.json': OpenAIFields,
  'forms/breadtts/transcription.json': OpenAIFields,
  'forms/cohere/transcription.json': CohereFields,
  'forms/deepgram/transcription.json': DeepgramFields,
  'forms/gladia/transcription.json': GladiaFields,
  'forms/google/transcription.json': GoogleFields,
  'forms/speko/transcription.json': SpekoFields,
  'forms/khayaai/transcription.json': KhayaFields,
  'forms/navana/transcription.json': NavanaFields,
};

function transcriptionForm(route: string, model?: string) {
  if (!model) return;
  return resolveProviderForm({ provider: model.split('/')[0], type: 'transcription', route, model,
    tags: route === 'websocket' || route === 'webrtc' ? ['realtime'] : [] });
}

export function hasTranscriptionSettings(route: GatewayTranscriptionEndpoint, fileModel?: string, liveModel?: string) {
  return !!(route === '/api/transcriptions' && fileModel
    || transcriptionForm(liveModel && !usesTranscriptionWebSocket(liveModel) ? 'webrtc' : 'websocket', liveModel) || transcriptionForm(route, fileModel));
}

export function TranscriptionSettingsDialog({ initial, onSave, onClose, route, fileModel, liveModel }: {
  initial: TranscriptionProviderPreferences; onSave: (value: TranscriptionProviderPreferences) => void; onClose: () => void;
  route: GatewayTranscriptionEndpoint; fileModel?: string; liveModel?: string;
}) {
  const { t } = useAppTranslation();
  const f = useFields();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  const [value, setValue] = useState(initial);
  const [tab, setTab] = useState<string>();
  const [reset, setReset] = useState(0);
  const fileProvider = fileModel?.split('/')[0];
  const liveProvider = liveModel?.split('/')[0];
  const native = route === '/v1/audio/transcriptions';
  const batch = route === '/api/transcriptions' && !!fileModel;
  const fileForm = transcriptionForm(route, fileModel);
  const liveForm = transcriptionForm(liveModel && !usesTranscriptionWebSocket(liveModel) ? 'webrtc' : 'websocket', liveModel);
  const Override = fileForm && fileOverrides[fileForm.id];
  const panels = [...new Set([fileForm && fileProvider, liveForm && liveProvider].filter((provider): provider is string => !!provider))];
  const nativeGeneral = native && panels.includes('openai');
  const tabs = [...(batch || nativeGeneral ? [['general', t('General'), 'settings'] as const] : []), ...panels.filter(provider => !(nativeGeneral && provider === 'openai'))
    .map(provider => [provider, providerName(provider)] as const)];
  const active = tabs.some(([key]) => key === tab) ? tab : nativeGeneral ? 'general' : panels[0] ?? tabs[0]?.[0];
  const liveDraft = liveModel ? liveTranscriptionDraft(liveModel, value) : {};
  const googleLive = configObject(liveDraft.inputAudioTranscription);
  const updateLive = (options: TranscriptionConfig) => {
    if (liveModel) setValue(current => ({ ...current, liveOptions: { ...current.liveOptions, [liveModel]: options } }));
  };
  const updateGoogle = (patch: typeof value.googleLive) => updateLive({ ...liveDraft, inputAudioTranscription: { ...googleLive, ...patch } });
  return <dialog ref={dialog} className="chat-settings chat-tools-dialog image-settings-dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); onSave(value); dialog.current?.close(); }}>
      <header className="chat-settings-header">
        <h2 id={`${id}-title`}>{t('Settings')}</h2>
        <Button type="button" className="chat-close" variant="subtle" aria-label={t('Close')} onClick={() => dialog.current?.close()}><ChatIcon name="close" /></Button>
      </header>
      {!!tabs.length && <DialogTabs id={id} label={t('Transcription settings sections')} tabs={tabs} value={active ?? ''} onChange={setTab} />}
      {!tabs.length && <p role="status">{t('No settings for this model and route.')}</p>}
      {tabs.map(([key]) => {
        const provider = key === 'general' && nativeGeneral ? 'openai' : key;
        return <div key={key} role="tabpanel" id={`${id}-${key}-panel`} aria-labelledby={`${id}-${key}-tab`} hidden={active !== key} onInvalid={() => setTab(key)}>
          {key === 'general' && batch && <section className="chat-tool-card">
            <h3>{t('Timestamps')}</h3>
            <div className="chat-tool-switches">
              {transcriptionTimestampGranularities.map(kind => f.toggle(kind === 'word' ? 'Words' : 'Segments',
                value.timestampGranularities?.includes(kind), checked => setValue(current => ({ ...current,
                  timestampGranularities: transcriptionTimestampGranularities.filter(item => item === kind ? checked : current.timestampGranularities?.includes(item)),
                }))))}
            </div>
          </section>}
          {fileModel && fileForm && provider === fileProvider && <section className="chat-tool-card">
            <h3>{key === 'general' ? providerName(provider) : t(provider === 'openai' || provider === 'google' ? 'General' : 'File transcription')}</h3>
            <div className="image-settings-fields">{Override ? <Override key={reset} model={fileModel} route={route} options={value.providerOptions[provider] ?? {}}
              set={(name, option) => setValue(current => ({ ...current,
                providerOptions: { ...current.providerOptions, [provider]: { ...current.providerOptions[provider], [name]: option } },
              }))} /> : <ProviderSchemaEditor key={`${fileForm.id}:${reset}`} schema={fileForm.schema} value={value.providerOptions[provider] ?? {}}
                onChange={options => setValue(current => ({ ...current, providerOptions: { ...current.providerOptions, [provider]: options } }))} />}</div>
          </section>}
          {liveModel && liveForm && provider === liveProvider && <section className="chat-tool-card"><h3>{t('Real-time')}</h3><div className="image-settings-fields" key={reset}>
            {liveForm.id === 'forms/google/transcription/tag/realtime.json' ? <>
              <ListField label="Language codes" value={listValue(googleLive.languageCodes)} onChange={languageCodes => updateGoogle({ languageCodes })} />
              <ListField label="Custom vocabulary" value={listValue(googleLive.customVocabulary)} onChange={customVocabulary => updateGoogle({ customVocabulary })} />
              {f.choice('Transcription mode', googleLive.mode, ['VERBATIM', 'SMART'], mode => updateGoogle({ mode: mode === 'SMART' || mode === 'VERBATIM' ? mode : undefined }), 'VERBATIM')}
              {googleLive.mode === 'SMART' && f.text('Source text', googleLive.sourceText, sourceText => updateGoogle({ sourceText }), 65536)}
            </> : liveForm.id === 'forms/gladia/transcription/tag/realtime.json' ? <>
              <GladiaLanguage options={liveDraft} set={(name, option) => updateLive({ ...liveDraft, [name]: option })} />
              {liveForm.schema.properties?.profile && <ProviderSchemaEditor schema={{ properties: { profile: liveForm.schema.properties.profile } }}
                value={liveDraft} onChange={updateLive} />}
            </> : <ProviderSchemaEditor key={liveForm.id} schema={liveForm.schema} value={liveDraft} onChange={updateLive} />}
          </div></section>}
        </div>;
      })}
      <footer className="chat-tool-footer">
        {!!tabs.length && <Button type="button" variant="subtle" onClick={() => {
          setValue(current => ({ ...defaultTranscriptionProviders, timestampGranularities: batch ? undefined : current.timestampGranularities }));
          setTab('general'); setReset(value => value + 1);
        }}>{t('Restore defaults')}</Button>}
        <Button type="button" variant="subtle" onClick={() => dialog.current?.close()}>{t('Cancel')}</Button>
        {!!tabs.length && <Button type="submit" variant="primary">{t('Save')}</Button>}
      </footer>
    </form>
  </dialog>;
}
