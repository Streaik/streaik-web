import { isOpenAICompaction, type ChatMessage } from '@streaik/gateway';
import { Button, Tooltip } from '@streaik/themes';
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ChatIcon } from './ChatIcon';
import { convertedAttachmentName } from './chatAttachments';
import type { AttachmentPart } from './chatAttachments';
import { decisionActivityDisplayInput, decisionActivityKind, isDecisionActivity } from './decisionActivity';
import { editorMarkdown } from './editorMarkdown';
import { useAppTranslation } from './i18n';
import { CostBadge } from './MessageActions';
import { toolResultCost } from './messageMetadata';
import type { OutputAttachment } from './outputAttachments';
import { ToolDetails } from './ToolDetails';
import { describeToolOutput } from './toolOutputContent';
import { isWorldPart, readWorldOutput, worldMedia } from './worldActivity';
import { WorldPlayer } from './WorldPlayer';

type Part = ChatMessage['parts'][number];
export type Invocation = Extract<Part, { toolCallId: string }>;
type ActivityPart = Extract<Part, { type: 'reasoning' }> | Invocation;
type Group = { type: 'text'; start: number; text: string } | { type: 'activity'; start: number; parts: ActivityPart[] }
  | { type: 'attachment'; start: number; name?: string; part: AttachmentPart };

export function groupMessageParts(parts: readonly Part[], user = false, showDecisions = true, foldTrailingActivity = false): Group[] {
  const groups: Group[] = [];
  parts.forEach((part, start) => {
    const last = groups.at(-1);
    const attachmentName = user ? convertedAttachmentName(part) : undefined;
    if (user && (part.type === 'file' || (part.type === 'text' && attachmentName))) {
      groups.push({ type: 'attachment', start, name: part.type === 'file' ? part.filename : attachmentName, part });
    } else if (part.type === 'text' && part.text) {
      if (last?.type === 'text') last.text += part.text;
      else groups.push({ type: 'text', start, text: part.text });
    } else if ((part.type === 'reasoning' && part.text.trim()) || 'toolCallId' in part) {
      if (!showDecisions && isDecisionActivity(part)) return;
      if (last?.type === 'activity') last.parts.push(part);
      else groups.push({ type: 'activity', start, parts: [part] });
    }
  });
  if (foldTrailingActivity && !user) {
    const trailing = groups.at(-1);
    const finalText = groups.at(-2);
    if (trailing?.type === 'activity' && finalText?.type === 'text') {
      const preceding = groups.at(-3);
      if (preceding?.type === 'activity') {
        preceding.parts.push(...trailing.parts);
        groups.pop();
      } else {
        groups.splice(-2, 2, trailing, finalText);
      }
    }
  }
  return groups;
}

export function invocationName(part: Invocation) {
  return part.title || (part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5));
}

const toolStates = {
  'input-streaming': 'Preparing tool',
  'input-available': 'Tool requested',
  'input-error': 'Tool failed',
  'approval-requested': 'Awaiting approval',
  'approval-responded': 'Approved',
  'output-available': 'Completed',
  'output-error': 'Tool failed',
  'output-denied': 'Declined',
} as const;

export function ChatActivity({ parts, renderMarkdown, replyAttachments }: {
  parts: ActivityPart[]; renderMarkdown: (text: string) => ReactNode; replyAttachments?: readonly OutputAttachment[];
}) {
  const { t } = useAppTranslation();
  const [manualPage, setManualPage] = useState<number>();
  const lastPage = parts.length - 1;
  const page = Math.min(manualPage ?? lastPage, lastPage);
  const part = parts[page];
  const reasoning = part.type === 'reasoning';
  const compaction = isOpenAICompaction(part);
  const decision = decisionActivityKind(part);
  const input = reasoning ? undefined : part.input;
  const displayInput = useMemo(() => decision ? decisionActivityDisplayInput(input) : input, [decision, input]);
  const output = reasoning ? undefined : part.output;
  const world = !reasoning && isWorldPart(part) ? readWorldOutput(output) : undefined;
  const result = useMemo(() => {
    if (!world) return describeToolOutput(output);
    const media = worldMedia(world);
    return { output: { ...world.structuredContent.world, audio: media.audio?.mimeType, video: media.video?.mimeType } };
  }, [world, output]);
  const preview = useMemo(() => editorMarkdown(part), [part]);
  const title = world ? t('Generated world') : reasoning ? t('Reasoning') : decision === 'route' ? t('Route decision')
    : decision ? t('Decision', { context: 'card' }) : compaction ? t(part.state === 'output-available' ? 'Context compacted' : 'Compacting context') : invocationName(part);
  const fallback = decision && output && typeof output === 'object' && 'fallback' in output && output.fallback === true;
  const state = world || reasoning || compaction ? undefined : part.approval?.approved === false ? 'Declined'
    : fallback ? 'Fallback used' : result.isError ? 'Tool failed' : toolStates[part.state];
  const signature = !reasoning && part.state === 'output-available' && part.approval?.approved === true ? part.approval.signature : undefined;
  return <section className="chat-activity" aria-label={t('Assistant activity')}>
    <header className="chat-activity-header">
      <ChatIcon name={reasoning ? 'brain' : 'tool'} />
      <strong>{title}</strong>
      {state && <span className="chat-tool-badge">{t(state)}</span>}
      <CostBadge cost={toolResultCost(part)} tool />
      {typeof signature === 'string' && signature.trim() && <Tooltip content={signature} visualOnly>
        <span className="chat-badge" role="img" tabIndex={0} aria-label={t('Approval signature')} aria-description={signature}>
          <ChatIcon name="moderation" />
        </span>
      </Tooltip>}
      {parts.length > 1 && <div className="chat-activity-pages">
        <Button type="button" variant="subtle" aria-label={t('Previous activity')} disabled={page === 0}
          onClick={() => setManualPage(page - 1)}><span aria-hidden="true">‹</span></Button>
        <span aria-live="polite">{t('{{page, number}} of {{count, number}}', { page: page + 1, count: parts.length })}</span>
        <Button type="button" variant="subtle" aria-label={t('Next activity')} disabled={page === lastPage}
          onClick={() => setManualPage(page + 1)}><span aria-hidden="true">›</span></Button>
      </div>}
    </header>
    {reasoning ? <div className="chat-activity-body">{renderMarkdown(part.text)}</div> : !compaction && <div className="chat-activity-body" key={part.toolCallId}>
      {part.errorText && <p>{decision ? t(part.errorText) : part.errorText}</p>}
      <ToolDetails input={displayInput} result={result} preview={preview} replyAttachments={replyAttachments}
        world={world && <WorldPlayer id={part.toolCallId} output={world} />} />
    </div>}
  </section>;
}
