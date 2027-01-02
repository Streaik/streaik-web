import type { ChatMessage } from '@streaik/gateway';
import { Button, Tooltip } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import { useState } from 'react';
import { OutputAttachmentMenu } from './AssistantAttachments';
import { ChatIcon } from './ChatIcon';
import { MessageSources } from './MessageSources';
import { agentCheckLabels, agentCheckResults } from './agentEvaluations';
import { browserNumberFormat, useAppTranslation } from './i18n';
import { messageCost, messageTokens, nonnegativeNumber } from './messageMetadata';
import type { OutputAttachment } from './outputAttachments';
import type { MessageSpeechState, ToggleMessageSpeech } from './useMessageSpeech';

const integer = browserNumberFormat({ maximumFractionDigits: 0 });
const seconds = browserNumberFormat({ maximumFractionDigits: 2 });
const costFormat = browserNumberFormat({ minimumFractionDigits: 2, maximumFractionDigits: 8 });

function Badge({ icon, label, value, format, unit = '', details, tooltip }: {
  icon: IconName; label: string; value: unknown; format: Intl.NumberFormat; unit?: string; details?: string; tooltip?: string;
}) {
  const amount = nonnegativeNumber(value);
  if (amount === undefined) return null;
  const text = `${format.format(amount)}${unit}`;
  return <Tooltip content={tooltip ?? (details ? `${label} (${details})` : label)} visualOnly><span className="chat-badge" role="img"
    aria-label={`${label}: ${text}${details ? ` (${details})` : ''}`} aria-description={tooltip}><ChatIcon name={icon} />{text}</span></Tooltip>;
}

export function CostBadge({ cost, tool = false }: { cost?: number; tool?: boolean }) {
  const { t } = useAppTranslation();
  return <Badge icon="cost" label={t(tool ? 'Gateway cost' : 'Estimated cost')} value={cost} format={costFormat}
    tooltip={tool ? undefined : t('Estimated cost. Actual costs may vary.')} />;
}

export function MessageActions({ message, userText, showMessageTokens, showMetrics, pendingReply, queued, speechState, onReadAloud, attachments, menuContainer }: {
  message: ChatMessage; userText?: string; showMessageTokens: boolean; showMetrics: boolean;
  pendingReply: boolean; queued?: boolean; speechState?: MessageSpeechState; onReadAloud?: ToggleMessageSpeech;
  attachments?: readonly OutputAttachment[]; menuContainer: HTMLDivElement | null;
}) {
  const { t } = useAppTranslation();
  const [copyStatus, setCopyStatus] = useState('');
  const user = message.role === 'user';
  const showQueued = user && queued;
  const text = user ? userText : message.parts.flatMap(part => part.type === 'text' && part.text ? [part.text] : []).join('\n\n');
  const spokenText = message.role === 'assistant' && (!pendingReply || speechState) ? text?.trim() : undefined;
  const speaking = speechState?.phase === 'generating' || speechState?.phase === 'playing';
  const speechLabel = speechState?.phase === 'generating' ? t('Cancel speech generation') : speaking ? t('Stop reading aloud') : t('Read aloud');
  if (user && !text && !showQueued) return null;
  const metadata = user ? undefined : message.metadata;
  const checks = message.role === 'assistant' && !pendingReply ? agentCheckResults(metadata?.evaluations) : [];
  const passed = checks.filter(check => check.passed).length;
  const checkDetails = checks.map(check => `${t(agentCheckLabels[check.key])}: ${t(check.passed ? 'Passed' : 'Failed')}`).join(' · ');
  const { providerMetadata, gateway } = metadata ?? {};
  const metrics = providerMetadata?.gateway ?? gateway;
  const { cost } = messageCost(metadata);
  const { input, output, total: tokens } = messageTokens(metadata);
  const breakdown = [input !== undefined ? t('{{count, number}} input', { count: input }) : '', output !== undefined ? t('{{count, number}} output', { count: output }) : '']
    .filter(Boolean).join(' · ');
  return <div className="chat-message-actions">
    {text && <Button variant="subtle" className="chat-copy" aria-label={t(user ? 'Copy user message' : 'Copy assistant message')} title={t('Copy')} onClick={async () => {
      try { await navigator.clipboard.writeText(text); setCopyStatus('Copied'); }
      catch { setCopyStatus('Copy failed'); }
    }}><ChatIcon name={copyStatus === 'Copied' ? 'check' : 'copy'} /></Button>}
    {showQueued && <Button variant="subtle" className="chat-queued" aria-label={t('Queued')} title={t('Queued')}
      aria-disabled="true" tabIndex={-1}><ChatIcon name="timer" /></Button>}
    {spokenText && <Button type="button" variant="subtle" className="chat-read-aloud" disabled={!onReadAloud}
      aria-label={speechLabel} title={onReadAloud ? speechLabel : t('No configured speech model is available.')}
      onClick={() => { void onReadAloud?.(message.id, spokenText); }}><ChatIcon name={speaking ? 'stop' : 'audio'} /></Button>}
    {!!attachments?.length && menuContainer && <OutputAttachmentMenu files={attachments} container={menuContainer} />}
    {showMessageTokens && <Badge icon="tokens" label={t(tokens !== undefined ? 'Total tokens' : input !== undefined ? 'Input tokens' : 'Output tokens')}
      value={tokens ?? input ?? output} format={integer} details={tokens !== undefined ? breakdown : undefined} />}
    <CostBadge cost={cost} />
    {showMetrics && <>
      <Badge icon="timer" label={t('Time to first token')} value={metrics?.ttft} format={seconds} unit=" s" />
      <Badge icon="speed" label={t('Tokens per second')} value={metrics?.tps} format={integer} unit=" tok/s" />
    </>}
    {checks.length > 0 && <Tooltip content={checkDetails} visualOnly>
      <span className="chat-badge" role="img" tabIndex={0}
        aria-label={t('{{passed}} of {{total}} tests passed', { passed, total: checks.length })} aria-description={checkDetails}>
        <ChatIcon name={passed === checks.length ? 'check' : 'agents'} />{passed}/{checks.length}
      </span>
    </Tooltip>}
    <MessageSources message={message} container={menuContainer} />
    {copyStatus && <span role="status">{t(copyStatus)}</span>}
    {speechState?.phase === 'generating' && <span role="status">{t('Generating speech…')}</span>}
    {speechState?.phase === 'blocked' && <span role="status">{t('Select Read aloud again to play this message.')}</span>}
    {speechState?.phase === 'error' && <span role="alert">{t(speechState.message)}</span>}
  </div>;
}
