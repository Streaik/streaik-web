import { isMediaHeader } from '@streaik/gateway';
import { Button, JsonViewer, Tooltip } from '@streaik/themes';
import { useEffect, useId, useRef, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { providerName } from './aiCatalog';
import { AssistantSpeaker } from './AssistantSpeaker';
import { ChatIcon } from './ChatIcon';
import { DialogTabs } from './DialogTabs';
import { browserNumberFormat, useAppTranslation } from './i18n';
import { CostBadge } from './MessageActions';
import { MessageTime } from './MessageTime';
import './mediaDetails.css';

const costFormat = browserNumberFormat({ minimumFractionDigits: 2, maximumFractionDigits: 8 });
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function MediaDetailsButton({ name, onClick }: { name: string; onClick: () => void }) {
  const { t } = useAppTranslation();
  const label = t('Details');
  return <Tooltip content={label}><button type="button" className="chat-row-button" aria-haspopup="dialog"
    aria-label={`${label}: ${name}`} onClick={event => { event.currentTarget.focus(); onClick(); }}><ChatIcon name="info" /></button></Tooltip>;
}

export function mediaCost(result: unknown) {
  const cost = object(object(object(result).providerMetadata).gateway).cost;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

function Body({ value }: { value: unknown }) {
  if (typeof value === 'string') {
    try { return <JsonViewer value={JSON.parse(value)} />; }
    catch { return <pre className="media-details-text">{value}</pre>; }
  }
  return <JsonViewer value={value as ComponentProps<typeof JsonViewer>['value']} />;
}

function Headers({ entries }: { entries: [string, unknown][] }) {
  const { t } = useAppTranslation();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const visible = entries.filter(([key, value]) => `${key}: ${String(value)}`.toLowerCase().includes(needle));
  return <div className="media-details-headers">
    <input type="search" className="ui-input" aria-label={`${t('Search')} Headers`} placeholder={t('Search...')}
      value={query} onChange={event => setQuery(event.currentTarget.value)} />
    {visible.length ? <JsonViewer value={Object.fromEntries(visible)} label="Headers" /> : <p role="status">{t('No matches found.')}</p>}
  </div>;
}

type Tab = { id: string; label: string; content: ReactNode };

export function MediaDetails({ title, result, model, timestamp, cost, batch, primary, extra = [], action, image, transcription, onClose }: {
  title: string; result?: unknown; model?: string; timestamp?: string | number; cost?: number; batch?: boolean;
  primary: Tab; extra?: Tab[]; action?: ReactNode; image?: boolean; transcription?: { showProviderLogo: boolean }; onClose: () => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState(primary.id);
  const wire = object(result);
  const response = object(wire.response);
  const request = object(wire.request);
  const headers = Object.entries(object(response.headers)).filter(([name, value]) => typeof value === 'string' && isMediaHeader(name));
  const tabs = [primary, ...extra];
  if (headers.length) tabs.push({ id: 'headers', label: 'Headers', content: <Headers entries={headers} /> });
  if (request.body != null) tabs.push({ id: 'request', label: t('Request'), content: <Body value={request.body} /> });
  if (response.body != null) tabs.push({ id: 'response', label: t('Response'), content: <Body value={response.body} /> });
  for (const [provider, value] of Object.entries(object(wire.providerMetadata))) {
    if (transcription && provider === 'gateway') continue;
    if (value != null) tabs.push({ id: `provider-${tabs.length}`, label: provider === 'gateway' ? t('Gateway') : providerName(provider),
      content: <JsonViewer value={value as ComponentProps<typeof JsonViewer>['value']} /> });
  }
  const responseModel = typeof response.modelId === 'string' && response.modelId.trim() ? response.modelId : undefined;
  const modelId = transcription ? model || responseModel : responseModel ?? model;
  const recordedAt = typeof response.timestamp === 'string' ? Date.parse(response.timestamp) : NaN;
  const date = new Date(Number.isFinite(recordedAt) ? recordedAt : timestamp ?? NaN);
  const price = transcription ? cost ?? mediaCost(result) : mediaCost(result) ?? cost;
  const amount = price !== undefined && Number.isFinite(price) && price >= 0 ? costFormat.format(price) : undefined;
  const created = Number.isFinite(date.getTime());

  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} className={`chat-settings media-details${image ? ' image-preview-dialog' : ''}`}
    aria-labelledby={`${id}-title`} onClose={onClose}>
    <header className="chat-settings-header">
      <h2 id={`${id}-title`}>{title}</h2>
      <div className="media-details-actions">{action}
        <Button type="button" variant="subtle" className="chat-close" aria-label={t('Close')} onClick={() => dialog.current?.close()}>
          <ChatIcon name="close" />
        </Button>
      </div>
    </header>
    <DialogTabs id={id} label={title} tabs={tabs.map(({ id, label }) => [id, label])} value={tab} onChange={setTab} />
    {tabs.map(({ id: key, content }) => <section key={key} id={`${id}-${key}-panel`} aria-labelledby={`${id}-${key}-tab`}
      role="tabpanel" tabIndex={0} hidden={tab !== key}>{tab === key && <>
      {key === primary.id && (modelId || created || amount) && <div className="audio-card-badges media-details-badges">
        {modelId && (transcription ? <span className="chat-badge"><AssistantSpeaker model={modelId} showProviderLogo={transcription.showProviderLogo} /></span>
          : <span className="chat-badge" title={modelId}><ChatIcon name="models" /><span>{modelId}</span></span>)}
        {created && (transcription ? <span title={date.toLocaleString()}>
          <MessageTime timestamp={date.getTime()} className="chat-badge" /></span> : <span className="chat-badge" title={t('Generated at')}>
          <time dateTime={date.toISOString()}>{date.toLocaleString()}</time></span>)}
        {transcription ? <CostBadge cost={price} /> : amount && <span className="chat-badge" title={t(batch ? 'Batch cost' : 'Gateway cost')}><ChatIcon name="cost" />
          <span>{batch ? t('Batch: {{amount}}', { amount }) : amount}</span></span>}
      </div>}
      {content}
    </>}</section>)}
  </dialog>;
}
