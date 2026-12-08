import { CsvViewer, JsonViewer, Select } from '@streaik/themes';
import { lazy, Suspense, useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { DialogTabs } from './DialogTabs';
import { useAppTranslation } from './i18n';
import type { MarkdownPreview } from './markdownPreview';
import type { OutputAttachment } from './outputAttachments';
import type { describeToolOutput } from './toolOutputContent';
import { csvResourceDataUrl } from './toolResources';
import type { CsvResource } from './toolResources';

export function ToolValue({ value }: { value: unknown }) {
  const { t } = useAppTranslation();
  return value !== null && typeof value === 'object' ? <JsonViewer value={value} />
    : <pre className="chat-tool-value">{value === undefined ? t('No data.') : String(value)}</pre>;
}

type Tab = 'world' | 'input' | 'structured' | 'csv' | 'text' | 'images' | 'output' | `markdown-${number}`;
const AssistantMarkdown = lazy(() => import('./AssistantMarkdown'));

function ToolMarkdown({ preview }: { preview: MarkdownPreview }) {
  const { t } = useAppTranslation();
  return <div className="chat-tool-markdown">
    <Suspense fallback={<ToolValue value={preview.text} />}><AssistantMarkdown text={preview.text} /></Suspense>
    {preview.truncated && <p className="chat-tool-badge">{t('Preview truncated.')}</p>}
  </div>;
}

function csvSource(resource?: CsvResource) {
  if (!resource || resource.blob === undefined) return resource?.text;
  const decoded = atob(resource.blob);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
  return new Blob([bytes], { type: resource.mediaType });
}

function ToolCsv({ files, replyAttachments }: { files: readonly CsvResource[]; replyAttachments?: readonly OutputAttachment[] }) {
  const { t } = useAppTranslation();
  const id = useId();
  const [selected, select] = useState<string>();
  const file = files.find(file => file.uri === selected) ?? files[0];
  const source = useMemo(() => csvSource(file), [file]);
  const inReplyMenu = useMemo(() => {
    if (!file || !replyAttachments?.length) return false;
    const url = csvResourceDataUrl(file);
    return replyAttachments.some(attachment => !attachment.reference && attachment.url === url);
  }, [file, replyAttachments]);
  if (!file || source === undefined) return null;
  const label = (file: CsvResource, index: number) => file.name ?? `attachment-${index + 1}.csv`;
  return <>
    {files.length > 1 && <Select id={id} label={t('CSV attachment')} value={file.uri} onValueChange={select}
      options={files.map((file, index) => ({ value: file.uri, label: label(file, index) }))} />}
    <CsvViewer key={file.uri} source={source} previewText={file.text} filename={label(file, files.indexOf(file))}
      mediaType={file.mediaType} showDownload={!inReplyMenu} translate={key => t(key)} />
  </>;
}

export function ToolDetails({ input, result, preview, mode = 'activity', replyAttachments, world }: {
  input: unknown; result?: ReturnType<typeof describeToolOutput>; preview?: MarkdownPreview;
  mode?: 'activity' | 'result' | 'execution'; replyAttachments?: readonly OutputAttachment[]; world?: ReactNode;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const [selected, select] = useState<Tab>();
  const panels: [Tab, string, ReactNode][] = [];
  if (world) panels.push(['world', t('World'), world]);
  if (input !== undefined || mode !== 'activity') panels.push(['input', t('Input'), <ToolValue value={input} />]);
  if (result?.structured) panels.push(['structured', t('Structured'), <ToolValue value={result.structured} />]);
  if (result?.csv?.length) panels.push(['csv', t('CSV'), <ToolCsv files={result.csv} replyAttachments={replyAttachments} />]);
  if (result?.text?.length) panels.push(['text', t('Text'), <ToolValue value={result.text.join('\n\n')} />]);
  if (result?.images?.length) panels.push(['images', t('Images'), <div className="chat-tool-images">
    {result.images.map((src, index) => <img className="chat-mcp-image" key={index} src={src} decoding="async"
      alt={t('MCP image {{index, number}}', { index: index + 1 })} />)}
  </div>]);
  const hasOutput = result?.output !== undefined;
  if (hasOutput) panels.push(['output', t('Output'), <ToolValue value={result.output} />]);
  const documents = preview ? [preview] : result?.markdown ?? [];
  documents.forEach((document, index) => panels.push([`markdown-${index}`, document.name, <ToolMarkdown preview={document} />]));

  const initial = world ? 'world' : documents.length ? 'markdown-0' : result?.csv?.length ? 'csv'
    : mode === 'result' ? (hasOutput ? 'output' : panels.find(([key]) => key !== 'input')?.[0]) : undefined;
  const active = panels.some(([key]) => key === selected) ? selected : initial ?? panels[0]?.[0];
  if (!active) return null;
  return <div className="chat-tool-details">
    {mode === 'result' && result?.isError && <p className="chat-tool-error">{t('Tool returned an error.')}</p>}
    <DialogTabs id={id} label={t('Tool details')} tabs={panels.map(([key, label]) => [key, label])} value={active} onChange={select} />
    {panels.map(([key, , content]) => <div key={key} id={`${id}-${key}-panel`} className="chat-tool-panel" role="tabpanel" tabIndex={0}
      aria-labelledby={`${id}-${key}-tab`} hidden={key !== active}>{key === active ? content : null}</div>)}
  </div>;
}
