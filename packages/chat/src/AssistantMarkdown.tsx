import { Button, Chart, CsvViewer } from '@streaik/themes';
import { chartFence, parseChartSpec } from '@streaik/themes/chart-spec';
import { createContext, useContext, useId, useState } from 'react';
import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { csvFence } from './csvReply';
import { useAppTranslation } from './i18n';

const PreviewMarkdown = createContext('');

function PreviewBlock({ format, code, children }: { format: 'chart' | 'csv'; code: ReactNode; children: ReactNode }) {
  const { t } = useAppTranslation();
  const [showCode, setShowCode] = useState(false);
  const panel = useId();
  return <div className={`chat-${format}-block`}>
    <div className="chat-preview-controls" role="group" aria-label={t(format === 'chart' ? 'Chart view' : 'CSV view')}>
      <Button variant={showCode ? 'subtle' : 'primary'} aria-pressed={!showCode} aria-controls={panel} onClick={() => setShowCode(false)}>{t(format === 'chart' ? 'Chart' : 'CSV')}</Button>
      <Button variant={showCode ? 'primary' : 'subtle'} aria-pressed={showCode} aria-controls={panel} onClick={() => setShowCode(true)}>{t('Code')}</Button>
    </div>
    <div id={panel}>{showCode ? code : children}</div>
  </div>;
}

// CommonMark lets an unclosed fence run to EOF, even during streaming. Check the
// source positions before replacing the pre block; react-markdown supplies the
// decoded code text (with list/quote indentation removed) separately.
const PreviewPre: NonNullable<Components['pre']> = ({ node, children, ...props }) => {
  const markdown = useContext(PreviewMarkdown);
  const { t } = useAppTranslation();
  const source = <pre {...props}>{children}</pre>;
  const code = node?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code' || !Array.isArray(code.properties.className)) return source;
  const language = code.properties.className;
  const chart = language.includes(`language-${chartFence}`);
  const csv = language.includes(`language-${csvFence}`);
  if (!chart && !csv) return source;
  const text = code.children[0];
  const position = node?.position;
  if (!text || text.type !== 'text' || !position || position.start.line === position.end.line) return source;
  const start = position.start.offset;
  const end = position.end.offset;
  if (start === undefined || end === undefined) return source;
  const opening = markdown.slice(start, end).match(/^(?:`{3,}|~{3,})/u)?.[0];
  const closingLine = Math.max(markdown.lastIndexOf('\n', end - 1), markdown.lastIndexOf('\r', end - 1)) + 1;
  const closing = markdown.slice(closingLine, end).match(/^[\t >]*(`{3,}|~{3,})[\t ]*$/u)?.[1];
  if (!opening || !closing || opening[0] !== closing[0] || closing.length < opening.length) return source;
  if (csv) return <PreviewBlock format="csv" code={source}><CsvViewer source={text.value} filename="data.csv" translate={t} /></PreviewBlock>;
  const spec = parseChartSpec(text.value);
  return spec ? <PreviewBlock format="chart" code={source}><Chart spec={spec} translate={t} /></PreviewBlock> : source;
};

const components = { pre: PreviewPre } satisfies Components;

export default function AssistantMarkdown({ text, previews }: { text: string; previews?: boolean }) {
  return <PreviewMarkdown.Provider value={previews ? text : ''}>
    <Markdown skipHtml disallowedElements={['img']} remarkPlugins={[remarkGfm]} components={previews ? components : undefined}>{text}</Markdown>
  </PreviewMarkdown.Provider>;
}
