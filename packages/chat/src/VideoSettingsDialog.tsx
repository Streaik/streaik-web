import type { CatalogModel, VideoJsonObject } from '@streaik/gateway';
import { Button } from '@streaik/themes';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { ChatIcon } from './ChatIcon';
import { DialogTabs } from './DialogTabs';
import { useAppTranslation } from './i18n';
import { providerName } from './aiCatalog';
import { ImageFileField } from './ImageFileField';
import type { VideoFrameFiles } from './videoDraft';
import { defaultVideoPreferences, maxVideoCount, videoAspectRatioPattern, videoAspectRatios, videoResolutionPattern, videoResolutions } from './videoPreferences';
import type { VideoPreferences } from './videoPreferences';
import { Card, Choice, FieldGrid, setOption, Text } from './providerChat/fields';
import { ProviderSchemaEditor } from './ProviderSchemaEditor';
import { resolveProviderForm } from './providerForms';

type ProviderFormProps = { model: CatalogModel; value: VideoJsonObject; onChange: (value: VideoJsonObject) => void };
const providerOverrides: ReadonlyMap<string, ComponentType<ProviderFormProps>> = new Map([['forms/aderra/video.json', AderraVideoFields]]);

function AderraVideoFields({ value, onChange }: ProviderFormProps) {
  return <Card title="Video"><FieldGrid>
    <Choice label="Mode" value={value.mode} choices={['text', 'image', 'reference', 'edit', 'extend', 'swap', 'motion', 'lipsync', 'upscale']}
      onChange={mode => onChange(setOption(value, 'mode', mode))} />
    <Text label="Resolution" value={value.resolution} onChange={resolution => onChange(setOption(value, 'resolution', resolution))} />
    <Text label="Source" value={value.source_video_ref} onChange={source => onChange(setOption(value, 'source_video_ref', source))} />
  </FieldGrid></Card>;
}

function NumberField({ label, value, onChange, min, max, step, placeholder }: {
  label: string; value?: number; onChange: (value?: number) => void; min?: number; max?: number; step?: number | 'any'; placeholder?: string;
}) {
  const { t } = useAppTranslation();
  return <label><span>{t(label)}</span><input type="number" min={min} max={max} step={step} placeholder={placeholder ?? t('Default')}
    value={value ?? ''} onChange={event => {
      const number = event.currentTarget.valueAsNumber;
      onChange(Number.isFinite(number) ? number : undefined);
    }} /></label>;
}

function FormatField({ label, value, onChange, pattern, options }: {
  label: string; value?: string; onChange: (value?: string) => void; pattern: string;
  options: readonly (string | { value: string; label: string })[];
}) {
  const { t } = useAppTranslation();
  const id = useId();
  return <label><span>{t(label)}</span><input list={id} pattern={pattern} placeholder={t('Default')} value={value ?? ''}
    onChange={event => onChange(event.currentTarget.value || undefined)} />
    <datalist id={id}>{options.map(option => typeof option === 'string' ? <option key={option} value={option} />
      : <option key={option.value} value={option.value} label={option.label} />)}</datalist>
  </label>;
}

export function VideoSettingsDialog({ model, initial, frameFiles, onSave, onClose }: {
  model?: CatalogModel; initial: VideoPreferences; frameFiles: VideoFrameFiles;
  onSave: (value: VideoPreferences, frames: VideoFrameFiles) => void; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  const [value, setValue] = useState(initial);
  const [frames, setFrames] = useState(frameFiles);
  const [selectedTab, setTab] = useState('general');
  const provider = model?.provider;
  const form = model && resolveProviderForm({ provider: model.provider, type: 'video', route: '/api/videos', model: model.id, tags: model.tags });
  const Override = form && providerOverrides.get(form.id);
  const providerTab = provider && form ? `provider-${provider}` : undefined;
  const tab = selectedTab === providerTab ? selectedTab : 'general';
  function setOption<K extends keyof VideoPreferences>(key: K, option: VideoPreferences[K]) {
    setValue(current => ({ ...current, [key]: option }));
  }
  return <dialog ref={dialog} className="chat-settings chat-tools-dialog image-settings-dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); onSave(value, frames); dialog.current?.close(); }}>
      <header className="chat-settings-header">
        <h2 id={`${id}-title`}>{t('Settings')}</h2>
        <Button type="button" className="chat-close" variant="subtle" aria-label={t('Close')} onClick={() => dialog.current?.close()}><ChatIcon name="close" /></Button>
      </header>
      <DialogTabs id={id} label={t('Video settings sections')} tabs={[
        ['general', t('General'), 'settings'], ...(provider && providerTab ? [[providerTab, providerName(provider)] as const] : []),
      ]} value={tab} onChange={setTab} />
      <div id={`${id}-general-panel`} role="tabpanel" aria-labelledby={`${id}-general-tab`} hidden={tab !== 'general'} onInvalid={() => setTab('general')}>
        <section className="chat-tool-card"><h3>{t('Format')}</h3>
          <div className="image-settings-fields">
            <FormatField label="Resolution" value={value.resolution} pattern={videoResolutionPattern} options={videoResolutions}
              onChange={resolution => setOption('resolution', resolution)} />
            <FormatField label="Aspect ratio" value={value.aspectRatio} pattern={videoAspectRatioPattern} options={videoAspectRatios}
              onChange={ratio => setOption('aspectRatio', ratio)} />
          </div>
        </section>
        <section className="chat-tool-card"><h3>{t('Output')}</h3>
          <div className="image-settings-fields">
            <NumberField label="Number of videos" value={value.n} onChange={n => setOption('n', n)} min={1} max={maxVideoCount} placeholder="1" />
            <NumberField label="Max videos per request" value={value.maxVideosPerCall} onChange={cap => setOption('maxVideosPerCall', cap)} min={1} max={maxVideoCount} />
          </div>
        </section>
        <section className="chat-tool-card"><h3>{t('Properties')}</h3>
          <div className="image-settings-fields">
            <NumberField label="Duration (seconds)" value={value.duration} onChange={duration => setOption('duration', duration)} min={0.001} step="any" />
            <NumberField label="Frames per second" value={value.fps} onChange={fps => setOption('fps', fps)} min={0.001} step="any" />
            <NumberField label="Seed" value={value.seed} onChange={seed => setOption('seed', seed)} min={-2147483648} max={2147483647} />
            <label><span>{t('Generate audio')}</span><select value={value.generateAudio === undefined ? '' : String(value.generateAudio)}
              onChange={event => setOption('generateAudio', event.currentTarget.value === '' ? undefined : event.currentTarget.value === 'true')}>
              <option value="">{t('Default')}</option><option value="true">{t('On')}</option><option value="false">{t('Off')}</option>
            </select></label>
          </div>
        </section>
        <section className="chat-tool-card"><h3>{t('Frames')}</h3>
          <div className="image-settings-fields">
            <ImageFileField label={t('First frame')} value={frames.first_frame} onChange={file => setFrames(current => ({ ...current, first_frame: file }))} />
            <ImageFileField label={t('Last frame')} value={frames.last_frame} onChange={file => setFrames(current => ({ ...current, last_frame: file }))} />
          </div>
        </section>
      </div>
      {model && provider && providerTab && form && <div id={`${id}-${providerTab}-panel`} role="tabpanel"
        aria-labelledby={`${id}-${providerTab}-tab`} hidden={tab !== providerTab} onInvalid={() => setTab(providerTab)}>
        {(() => {
          const props = { value: value.byProvider[provider] ?? {}, onChange: (options: VideoJsonObject) => setValue(current => ({
          ...current, byProvider: { ...current.byProvider, [provider]: options },
          })) };
          return <>{Override && <Override model={model} {...props} />}<ProviderSchemaEditor schema={form.schema} advanced={!!Override} {...props} /></>;
        })()}
      </div>}
      <footer className="chat-tool-footer">
        <Button type="button" variant="subtle" onClick={() => { setValue(defaultVideoPreferences); setFrames({}); setTab('general'); }}>{t('Restore defaults')}</Button>
        <Button type="button" variant="subtle" onClick={() => dialog.current?.close()}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary" aria-label={t('Save video settings')}>{t('Save')}</Button>
      </footer>
    </form>
  </dialog>;
}
