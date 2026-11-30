import { Chart, CsvViewer } from '@streaik/themes';
import { chartFence, parseChartSpec } from '@streaik/themes/chart-spec';
import { createContext, useContext, useId, useState } from 'react';
import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { csvFence } from './csvReply';
import { DialogTabs } from './DialogTabs';
import { useAppTranslation } from './i18n';
import { closedFenceStart } from './markdownPreviews';

const PreviewMarkdown = createContext<{ markdown: string; csvNames?: ReadonlyMap<number, string>; menuAvailable?: boolean }>({ markdown: '' });

function PreviewBlock({ format, code, children }: { format: 'chart' | 'csv'; code: ReactNode; children: ReactNode }) {
  const { t } = useAppTranslation();
  const [active, select] = useState<'preview' | 'code'>('preview');
  const id = useId();
  return <div className={`chat-${format}-block`}>
    <DialogTabs id={id} label={t(format === 'chart' ? 'Chart view' : 'CSV view')}
      tabs={[['preview', t(format === 'chart' ? 'Chart' : 'CSV')], ['code', t('Code')]]} value={active} onChange={select} />
    <div id={`${id}-preview-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-preview-tab`} hidden={active !== 'preview'}>
      {active === 'preview' ? children : null}
    </div>
    <div id={`${id}-code-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-code-tab`} hidden={active !== 'code'}>
      {active === 'code' ? code : null}
    </div>
  </div>;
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
  if (!chart && !csv) return source;
  const text = code.children[0];
  const offset = closedFenceStart(markdown, node?.position);
  if (!text || text.type !== 'text' || offset === undefined) return source;
  if (csv) {
    const name = csvNames?.get(offset);
    return <PreviewBlock format="csv" code={source}>
      <CsvViewer source={text.value} filename={name ?? 'data.csv'} showDownload={!menuAvailable || !name} translate={t} />
    </PreviewBlock>;
  }
  const spec = parseChartSpec(text.value);
  return spec ? <PreviewBlock format="chart" code={source}><Chart spec={spec} translate={t} /></PreviewBlock> : source;
};

const components = { pre: PreviewPre } satisfies Components;

export default function AssistantMarkdown({ text, previews, csvNames, menuAvailable }: {
  text: string; previews?: boolean; csvNames?: ReadonlyMap<number, string>; menuAvailable?: boolean;
}) {
  return <PreviewMarkdown.Provider value={{ markdown: text, csvNames, menuAvailable }}>
    <Markdown skipHtml disallowedElements={['img']} remarkPlugins={[remarkGfm]} components={previews ? components : undefined}>{text}</Markdown>
  </PreviewMarkdown.Provider>;
}
