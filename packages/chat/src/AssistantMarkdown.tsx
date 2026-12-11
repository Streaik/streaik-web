import { Chart, CsvViewer, JsonViewer } from '@streaik/themes';
import { chartFence, parseChartSpec } from '@streaik/themes/chart-spec';
import { createContext, useContext, useId, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { csvFence } from './csvReply';
import { DialogTabs } from './DialogTabs';
import { useAppTranslation } from './i18n';
import { closedFenceStart } from './markdownPreviews';

const PreviewMarkdown = createContext<{ markdown: string; csvNames?: ReadonlyMap<number, string>; menuAvailable?: boolean }>({ markdown: '' });

const previewLabels = { chart: ['Chart view', 'Chart'], csv: ['CSV view', 'CSV'], json: ['JSON view', 'JSON'] } as const;

function PreviewBlock({ format, code, children }: { format: keyof typeof previewLabels; code: ReactNode; children: ReactNode }) {
  const { t } = useAppTranslation();
  const [active, select] = useState<'preview' | 'code'>('preview');
  const id = useId();
  const [label, preview] = previewLabels[format];
  return <div className={`chat-${format}-block`}>
    <DialogTabs id={id} label={t(label)} tabs={[['preview', t(preview)], ['code', t('Code')]]} value={active} onChange={select} />
    <div id={`${id}-preview-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-preview-tab`} hidden={active !== 'preview'}>
      {active === 'preview' ? children : null}
    </div>
    <div id={`${id}-code-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-code-tab`} hidden={active !== 'code'}>
      {active === 'code' ? code : null}
    </div>
  </div>;
}

function parseJson(source: string): ComponentProps<typeof JsonViewer>['value'] | undefined {
  try { return JSON.parse(source); } catch { return undefined; }
}

function JsonBlock({ value, code }: { value: ComponentProps<typeof JsonViewer>['value']; code: ReactNode }) {
  return <PreviewBlock format="json" code={code}><JsonViewer value={value} /></PreviewBlock>;
}

const PreviewPre: NonNullable<Components['pre']> = ({ node, children, ...props }) => {
  const { markdown, csvNames, menuAvailable } = useContext(PreviewMarkdown);
  const { t } = useAppTranslation();
  const source = <pre {...props}>{children}</pre>;
  const code = node?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code' || !Array.isArray(code.properties.className)) return source;
  const language = code.properties.className;
  const chart = language.includes(`language-${chartFence}`);
  const csv = language.includes(`language-${csvFence}`);
  const json = language.some(className => typeof className === 'string' && className.toLowerCase() === 'language-json');
  if (!chart && !csv && !json) return source;
  const text = code.children[0];
  const offset = closedFenceStart(markdown, node?.position);
  if (!text || text.type !== 'text' || offset === undefined) return source;
  if (csv) {
    const name = csvNames?.get(offset);
    return <PreviewBlock format="csv" code={source}>
      <CsvViewer source={text.value} filename={name ?? 'data.csv'} showDownload={!menuAvailable || !name} translate={t} />
    </PreviewBlock>;
  }
  if (json) {
    const value = parseJson(text.value);
    return value === undefined ? source : <JsonBlock value={value} code={source} />;
  }
  const spec = parseChartSpec(text.value);
  return spec ? <PreviewBlock format="chart" code={source}><Chart spec={spec} translate={t} /></PreviewBlock> : source;
};

const components = { pre: PreviewPre } satisfies Components;

export default function AssistantMarkdown({ text, previews, structuredOutput, csvNames, menuAvailable }: {
  text: string; previews?: boolean; structuredOutput?: boolean; csvNames?: ReadonlyMap<number, string>; menuAvailable?: boolean;
}) {
  // Structured replies are raw JSON. Give them the same preview and code UI as a fence,
  // without injecting Markdown into the saved, copied, or replayed message.
  const value = structuredOutput ? parseJson(text) : undefined;
  if (value !== undefined) return <JsonBlock value={value} code={<pre><code className="language-json">{text}</code></pre>} />;
  return <PreviewMarkdown.Provider value={{ markdown: text, csvNames, menuAvailable }}>
    <Markdown skipHtml disallowedElements={['img']} remarkPlugins={[remarkGfm]} components={previews ? components : undefined}>{text}</Markdown>
  </PreviewMarkdown.Provider>;
}
