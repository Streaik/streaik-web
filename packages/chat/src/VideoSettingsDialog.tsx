import type { CatalogModel, VideoJsonObject } from '@streaik/gateway';
import { Button } from '@streaik/themes';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { ChatIcon } from './ChatIcon';
import { DialogTabs } from './DialogTabs';
import { useAppTranslation } from './i18n';
import { providerName } from './aiCatalog';
import { canUseAsVideoImage, setVideoAttachmentRole, videoAttachmentRoleLabels } from './videoDraft';
import type { VideoAttachment, VideoAttachmentRole } from './videoDraft';
import { defaultVideoPreferences, maxVideoCount, videoAspectRatioPattern, videoAspectRatios, videoResolutionPattern, videoResolutions } from './videoPreferences';
import type { VideoPreferences } from './videoPreferences';

type ProviderFormProps = { model: CatalogModel; value: VideoJsonObject; onChange: (value: VideoJsonObject) => void };
const providerForms: ReadonlyMap<string, ComponentType<ProviderFormProps>> = new Map();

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
  label: string; value?: string; onChange: (value?: string) => void; pattern: string; options: readonly string[];
}) {
  const { t } = useAppTranslation();
  const id = useId();
  return <label><span>{t(label)}</span><input list={id} pattern={pattern} placeholder={t('Default')} value={value ?? ''}
    onChange={event => onChange(event.currentTarget.value || undefined)} />
    <datalist id={id}>{options.map(option => <option key={option} value={option} />)}</datalist>
  </label>;
}

export function VideoSettingsDialog({ model, initial, attachments, onSave, onClose }: {
  model?: CatalogModel; initial: VideoPreferences; attachments: VideoAttachment[];
  onSave: (value: VideoPreferences, attachments: VideoAttachment[]) => void; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  const [value, setValue] = useState(initial);
  const [inputs, setInputs] = useState(attachments);
  const [selectedTab, setTab] = useState('general');
  const provider = model?.provider;
  const ProviderForm = provider && providerForms.get(provider);
  const providerTab = provider && ProviderForm ? `provider-${provider}` : undefined;
  const tab = selectedTab === providerTab ? selectedTab : 'general';
  function setOption<K extends keyof VideoPreferences>(key: K, option: VideoPreferences[K]) {
    setValue(current => ({ ...current, [key]: option }));
  }
  return <dialog ref={dialog} className="chat-settings chat-tools-dialog image-settings-dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); onSave(value, inputs); dialog.current?.close(); }}>
      <header className="chat-settings-header">
        <h2 id={`${id}-title`}>{t('Video settings')}</h2>
        <Button type="button" className="chat-close" variant="subtle" aria-label={t('Close')} onClick={() => dialog.current?.close()}><ChatIcon name="close" /></Button>
      </header>
      <DialogTabs id={id} label={t('Video settings sections')} tabs={[
        ['general', t('General')], ...(provider && providerTab ? [[providerTab, providerName(provider)] as const] : []),
      ]} value={tab} onChange={setTab} />
      <div id={`${id}-general-panel`} role="tabpanel" aria-labelledby={`${id}-general-tab`} hidden={tab !== 'general'} onInvalid={() => setTab('general')}>
        <section className="chat-tool-card"><h3>{t('Video format')}</h3>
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
          <p className="video-settings-hint">{t('Set a per-request limit to split the total into separate video jobs.')}</p>
        </section>
        <section className="chat-tool-card"><h3>{t('Video properties')}</h3>
          <div className="image-settings-fields">
            <NumberField label="Duration (seconds)" value={value.duration} onChange={duration => setOption('duration', duration)} min={0.001} step="any" />
            <NumberField label="Frames per second" value={value.fps} onChange={fps => setOption('fps', fps)} min={0.001} step="any" />
            <NumberField label="Seed" value={value.seed} onChange={seed => setOption('seed', seed)} min={-2147483648} max={2147483647} />
            <label><span>{t('Generate audio')}</span><select value={value.generateAudio === undefined ? '' : String(value.generateAudio)}
              onChange={event => setOption('generateAudio', event.currentTarget.value === '' ? undefined : event.currentTarget.value === 'true')}>
              <option value="">{t('Default')}</option><option value="true">{t('On')}</option><option value="false">{t('Off')}</option>
            </select></label>
          </div>
          <p className="video-settings-hint">{t('Supported settings and media depend on the selected model.')}</p>
        </section>
        <section className="chat-tool-card"><h3>{t('Video inputs')}</h3>
          {!inputs.length ? <p className="video-settings-hint">{t('Use the plus menu below the prompt to add media or links.')}</p> : <div className="image-settings-fields">
            {inputs.map(attachment => <label key={attachment.id}><span className="video-input-name" title={attachment.name}>{attachment.name}</span>
              <select aria-label={t('Use {{name}} as', { name: attachment.name })} value={attachment.role ?? 'reference'}
                onChange={event => {
                  const role = event.currentTarget.value as VideoAttachmentRole;
                  setInputs(current => setVideoAttachmentRole(current, attachment.id, role));
                }}>
                {Object.entries(videoAttachmentRoleLabels).map(([role, label]) => <option key={role} value={role}
                  disabled={role !== 'reference' && !canUseAsVideoImage(attachment)}>{t(label)}</option>)}
              </select>
            </label>)}
          </div>}
        </section>
      </div>
      {model && provider && providerTab && ProviderForm && <div id={`${id}-${providerTab}-panel`} role="tabpanel"
        aria-labelledby={`${id}-${providerTab}-tab`} hidden={tab !== providerTab} onInvalid={() => setTab(providerTab)}>
        <ProviderForm model={model} value={value.byProvider[provider] ?? {}} onChange={options => setValue(current => ({
          ...current, byProvider: { ...current.byProvider, [provider]: options },
        }))} />
      </div>}
      <footer className="chat-tool-footer">
        <Button type="button" variant="subtle" onClick={() => { setValue(defaultVideoPreferences); setTab('general'); }}>{t('Restore defaults')}</Button>
        <Button type="button" variant="subtle" onClick={() => dialog.current?.close()}>{t('Cancel')}</Button>
        <Button type="submit" variant="primary" aria-label={t('Save video settings')}>{t('Save')}</Button>
      </footer>
    </form>
  </dialog>;
}
