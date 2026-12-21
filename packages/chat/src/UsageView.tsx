import { Button, Chart, Icon, TabList } from '@streaik/themes';
import type { IconName } from '@streaik/themes';
import type { ChartSpec } from '@streaik/themes/chart-spec';
import { useEffect, useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { ContentStorage } from './contentStorage.ts';
import { useAppTranslation } from './i18n';
import { mediaKinds } from './mediaUsage.ts';
import type { MediaUsage } from './mediaUsage.ts';
import { costTimeline, modelCosts } from './modelCosts.ts';
import { formatCost } from './usageFormatting.ts';
import { buildUsageAnalytics, sortedMapEntries, summarizeMetric, topCounts, topModelStats, topProviderStats, topToolStats } from './usageAnalytics.ts';
import type { UsageAnalytics } from './usageAnalytics.ts';
import './usage.css';

const groups = {
  Overview: ['Summary', 'Conversations', 'Activity', 'Parts', 'Attachments', 'Rich parts'],
  'Artificial Intelligence': ['Models', 'Agents', 'Providers', 'Matrix'],
  Consumption: ['Tokens', 'Cost', 'Models', 'Outliers'],
  Performance: ['Summary', 'TTFT', 'Throughput'],
  Tools: ['Tools', 'States', 'Results'],
  Media: [],
} as const;
type Group = keyof typeof groups;
type Section = (typeof groups)[Group][number];
const icons = {
  Overview: 'grid', 'Artificial Intelligence': 'brain', Consumption: 'usage', Performance: 'speed', Tools: 'tool', Media: 'images',
  Summary: 'info', Conversations: 'language', Activity: 'realtime', Parts: 'shapes', Attachments: 'attachment', 'Rich parts': 'structure',
  Models: 'models', Agents: 'agents', Providers: 'providers', Matrix: 'embedding', Tokens: 'tokens', Cost: 'cost', Outliers: 'ranking',
  TTFT: 'timer', Throughput: 'outputLimit', States: 'choice', Results: 'check',
} satisfies Record<Group | Section, IconName>;
type Translate = ReturnType<typeof useAppTranslation>['t'];
const format = (n: number | undefined, options?: Intl.NumberFormatOptions) => n === undefined || !Number.isFinite(n) ? '—' : n.toLocaleString(undefined, options);
const compact = (n: number | undefined) => format(n, { notation: 'compact', maximumFractionDigits: 1 });
const cost = (n?: number) => formatCost(n);
const percent = (n?: number) => format(n, { style: 'percent', maximumFractionDigits: 1 });
const score = (n?: number) => format(n === undefined ? undefined : (n < 100 ? Math.min(n, 99.9) : n) / 100,
  { style: 'percent', maximumFractionDigits: 1 });

type Load<T> = { value: T } | { error: true } | undefined;
function useUsage<T>(storage: ContentStorage, enabled: boolean, read: (store: ContentStorage, signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<{ store: ContentStorage; result: Load<T> }>();
  const [retry, setRetry] = useState(0);
  const value = result?.store === storage ? result.result : undefined;
  const needsLoad = !value;
  useEffect(() => {
    if (!enabled || !needsLoad) return;
    const request = new AbortController();
    void read(storage, request.signal).then(data => {
      if (!request.signal.aborted) setResult({ store: storage, result: { value: data } });
    }, () => {
      if (!request.signal.aborted) setResult({ store: storage, result: { error: true } });
    });
    return () => request.abort();
  }, [storage, enabled, read, retry, needsLoad]);
  return { value, retry: () => { setResult(undefined); setRetry(n => n + 1); } };
}

const readConversations = async (storage: ContentStorage, signal: AbortSignal) => {
  const conversations = await storage.usageConversations(signal);
  signal.throwIfAborted();
  return buildUsageAnalytics({ conversations });
};
// Reuse the cloud adapter's small hydration batches without multiplying concurrent asset-heavy reads.
async function readMedia(storage: ContentStorage, signal: AbortSignal) {
  const result = [];
  for (const kind of mediaKinds) {
    signal.throwIfAborted();
    try { result.push(await storage.usageMedia(kind, signal)); }
    catch { signal.throwIfAborted(); result.push(undefined); }
  }
  return result;
}

export default function UsageView({ storage }: { storage?: ContentStorage }) {
  const { t } = useAppTranslation();
  return <main className="catalog-main"><div className="usage-page">
    <h1>{t('Usage')}</h1>
    {storage ? <Dashboard storage={storage} t={t} /> : <p role="status">{t('No saved data')}</p>}
  </div></main>;
}

function Dashboard({ storage, t }: { storage: ContentStorage; t: Translate }) {
  const id = useId();
  const [group, setGroup] = useState<Group>('Overview');
  const [sections, setSections] = useState<Partial<Record<Group, string>>>({});
  const choices: readonly Section[] = groups[group];
  const section = sections[group] ?? choices[0];
  const setSection = (next: string) => setSections(values => ({ ...values, [group]: next }));
  const media = group === 'Media';
  const conversations = useUsage(storage, !media, readConversations);
  const standalone = useUsage(storage, media, readMedia);
  const tabs = <T extends Group | Section>(labels: readonly T[], prefix: string) => labels.map((value, i) => ({ value, label: t(String(value)),
    icon: <Icon name={icons[value]} size={16} />,
    id: `${id}-${prefix}-${i}`, panelId: `${id}-${prefix}-${i}-panel` }));
  const top = tabs(Object.keys(groups) as Group[], 'g');
  const current = top.find(item => item.value === group)!;
  const sub = tabs(choices, group.replaceAll(/[^a-z]/gi, ''));
  const selected = sub.find(item => item.value === section);
  return <>
    <TabList className="usage-groups" label={t('Usage')} moreLabel={t('More tabs')} items={top} value={group} onValueChange={setGroup} />
    <section className="usage-body" role="tabpanel" id={current.panelId} aria-labelledby={current.id}>
      {!media && selected && <TabList vertical className="usage-sections" label={t(group)} moreLabel={t('More tabs')} items={sub} value={section} onValueChange={setSection}
        fallback={<div className="usage-sections" role="tablist" aria-label={t(group)} aria-orientation="vertical">
          {sub.map((item, index) => <button key={item.id} id={item.id} type="button" role="tab" aria-controls={item.panelId}
            aria-selected={item.value === section} tabIndex={item.value === section ? 0 : -1} onClick={() => setSection(item.value)}
            onKeyDown={event => {
              const next = event.key === 'ArrowDown' ? (index + 1) % sub.length : event.key === 'ArrowUp' ? (index + sub.length - 1) % sub.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? sub.length - 1 : -1;
              if (next < 0) return;
              event.preventDefault(); setSection(sub[next].value); document.getElementById(sub[next].id)?.focus();
            }}>{item.icon}{item.label}</button>)}
        </div>} />}
      {media ? <LoadPanel load={standalone} t={t}>{data => <MediaPanel data={data} retry={standalone.retry} t={t} />}</LoadPanel>
        : <div className="usage-content" role="tabpanel" id={selected?.panelId} aria-labelledby={selected?.id} tabIndex={0}>
          <LoadPanel load={conversations} t={t}>{data => <Analysis a={data} group={group} view={section} t={t} />}</LoadPanel>
        </div>}
    </section>
  </>;
}

function LoadPanel<T>({ load, t, children }: { load: { value: Load<T>; retry: () => void }; t: Translate; children: (value: T) => ReactNode }) {
  if (!load.value) return <p role="status">{t('Loading usage…')}</p>;
  return 'error' in load.value ? <div role="alert">{t('Could not load usage.')} <Button onClick={load.retry}>{t('Retry')}</Button></div>
    : children(load.value.value);
}

function cards(items: [string, string | number][]) {
  return <dl className="usage-kpis">{items.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{typeof value === 'number' ? format(value) : value}</dd></div>)}</dl>;
}

type Point = readonly [string, number];
function plot(t: Translate, title: string, rows: readonly Point[], type: ChartSpec['type'] = 'bar', name = title, extra: ChartSpec['series'] = [], formatValue?: (value: number) => string) {
  const points = rows.map(([label, value], i) => ({ label, value, i }))
    .filter(({ value, i }) => Number.isFinite(value) && extra.every(series => Number.isFinite(series.values[i])));
  const used = new Set<string>();
  const labels = points.map(({ label }) => {
    const base = label.slice(0, 100);
    let distinct = base;
    for (let i = 2; used.has(distinct); i++) distinct = `${base} (${i})`;
    used.add(distinct);
    return distinct;
  });
  const spec = { title, type, labels, series: [{ name, values: points.map(p => p.value) },
    ...extra.map(series => ({ name: series.name, values: points.map(p => series.values[p.i]) }))] };
  return <div className="usage-chart">{points.length && (type !== 'doughnut' || points.some(p => p.value > 0))
    ? <Chart spec={spec} translate={t} formatValue={formatValue} /> : <><h3>{title}</h3><span>{t('No data')}</span></>}</div>;
}
const grid = (...children: ReactNode[]) => <div className="usage-grid">{children.map((child, i) => <div key={i}>{child}</div>)}</div>;

function CostRanking({ title, rows, t }: { title: string; rows: readonly Point[]; t: Translate }) {
  const max = rows.reduce((max, [, n]) => Math.max(max, n), 0);
  return <section className="usage-chart">
    <h3>{t(title)}</h3>
    {rows.length ? <ol className="usage-cost-ranking">{rows.map(([label, amount], i) => <li key={i}>
      <div><span>{label}</span><strong>{cost(amount)}</strong></div>
      <span className="usage-cost-track" aria-hidden="true"><span style={{ width: `${max > 0 ? amount / max * 100 : 0}%` }} /></span>
    </li>)}</ol> : <span>{t('No data')}</span>}
  </section>;
}

function ModelsCostPanel({ a, t }: { a: UsageAnalytics; t: Translate }) {
  const { total, rows } = useMemo(() => modelCosts(a.messageFacts), [a]);
  const trend = useMemo(() => costTimeline(rows.filter(row => row.byDay.size > 0).slice(0, 6)), [rows]);
  const [first, ...others] = trend.series;
  const coverage = ({ coverage, reported, requests }: typeof total) => coverage === undefined ? '—'
    : `${percent(coverage)} (${format(reported)} / ${format(requests)})`;
  return <>{cards([
    [t('Total cost'), cost(total.cost)], [t('Per request'), cost(total.average)],
    [t('Per 1M tokens'), cost(total.perMillion)], [t('Requests'), total.requests],
    [t('Coverage'), coverage(total)],
  ])}{grid(
    <CostRanking t={t} title="Top models by cost" rows={rows.flatMap(row => row.cost === undefined ? [] : [[row.model, row.cost] as const]).slice(0, 8)} />,
    plot(t, t('Cumulative cost by model'), first ? trend.labels.map((label, i) => [label, first.values[i]]) : [], 'line', first?.name, others, cost),
  )}<UsageTable t={t} title="Model costs" columns={['Model', 'Total', 'Per request', 'Per 1M tokens', 'Requests', 'Coverage', 'Share']}
    rows={rows.map(row => [row.model, cost(row.cost), cost(row.average), cost(row.perMillion), format(row.requests), percent(row.coverage), percent(row.share)])} wide />
  </>;
}

function Analysis({ a, group, view, t }: { a: UsageAnalytics; group: Group; view: string; t: Translate }) {
  const kpis = (...items: [string, string | number][]) => cards(items.map(([name, value]) => [t(name), value]));
  const bars = (title: string, rows: readonly Point[]) => plot(t, t(title), rows);
  const breakdown = (title: string, map: Map<string, number>, ring = false) => plot(t, t(title), topCounts(map).map(p => [t(p.label), p.count]), ring ? 'doughnut' : 'bar');
  // Compact long timeseries by calendar month/year rather than dropping older history.
  const trend = (title: string, map: Map<string, number>) => plot(t, t(title), timeline(map), 'line');
  const rankedConversations = (metric: 'messageCount' | 'cost'): Point[] => a.conversationFacts.filter(c => c[metric] > 0)
    .sort((x, y) => y[metric] - x[metric]).slice(0, 12).map(c => [c.name === 'New chat' ? t(c.name) : c.name, c[metric]]);
  switch (`${group}:${view}`) {
    case 'Overview:Summary': return <>{kpis(['Agentic', score(a.agenticScore)], ['Conversations', a.conversations], ['Messages', a.messages],
      ['Models', a.modelStats.size], ['Agents', a.agentStats.size], ['Total tokens', compact(a.tokenTotals.messagesWithUsage ? a.tokenTotals.total : undefined)],
      ['Estimated cost', cost(a.messagesWithCost ? a.totalCost : undefined)])}
      {grid(breakdown('Role mix', a.roleCounts, true), trend('Activity over time', a.dailyMessages))}</>;
    case 'Overview:Conversations': {
      const bands = ['0–2', '3–5', '6–10', '11–20', '21+'] as const;
      const counts = [0, 0, 0, 0, 0];
      for (const { messageCount: n } of a.conversationFacts) counts[n <= 2 ? 0 : n <= 5 ? 1 : n <= 10 ? 2 : n <= 20 ? 3 : 4]++;
      return grid(bars('Conversation sizes', a.conversations ? bands.map((label, i) => [label, counts[i]]) : []), bars('Top conversations by messages', rankedConversations('messageCount')));
    }
    case 'Overview:Activity': return grid(bars('Hour of day', sortedMapEntries(a.hourCounts)), trend('Daily tokens', a.dailyTokens));
    case 'Overview:Parts': return <>{kpis(['Parts', a.parts], ['Characters', compact(a.textChars)])}{grid(breakdown('Part types', a.contentTypeCounts), breakdown('Sources', a.sourceTypeCounts, true))}</>;
    case 'Overview:Attachments': return breakdown('Attachment types', a.attachmentTypeCounts);
    case 'Overview:Rich parts': return kpis(['Reasoning', a.messagesWithReasoning], ['Data parts', a.messagesWithDataParts], ['Sources', a.messagesWithSources], ['Structured output', a.messagesWithStructuredOutput]);
    case 'Artificial Intelligence:Models': case 'Artificial Intelligence:Agents': {
      const agents = view === 'Agents';
      const stats = agents ? a.agentStats : a.modelStats;
      const all = topModelStats(stats, stats.size); const top = all.slice(0, 12);
      return <>{grid(bars(agents ? 'Top agents' : 'Top models', top.map(p => [p.label, p.count])), bars(agents ? 'Agent tokens' : 'Model tokens', top.map(p => [p.label, p.tokens])))}
        <UsageTable t={t} columns={[agents ? 'Agent' : 'Model', 'Messages', 'Tokens', 'Cost']} rows={all.map(p => [p.label, format(p.count), compact(p.tokens), cost(p.messagesWithCost ? p.cost : undefined)])} /></>;
    }
    case 'Artificial Intelligence:Providers': {
      const top = topProviderStats(a.providerStats, 15);
      return grid(bars('Top providers', top.map(p => [p.label, p.count])), bars('Models per provider', top.map(p => [p.label, p.models.size])));
    }
    case 'Artificial Intelligence:Matrix': {
      const providers = topProviderStats(a.providerStats, 8), models = topModelStats(a.modelStats, 8);
      const counts = new Map<string, number>();
      for (const f of a.messageFacts) if (f.entityKind === 'model' && f.modelKey && f.providerKey) {
        const key = JSON.stringify([f.modelKey, f.providerKey]); counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const series = models.map(m => ({ name: m.label, values: providers.map(p => counts.get(JSON.stringify([m.key, p.key])) ?? 0) }));
      return plot(t, t('Provider / model matrix'), series.length ? providers.map((p, i) => [p.label, series[0].values[i]]) : [], 'bar', series[0]?.name, series.slice(1));
    }
    case 'Consumption:Tokens': {
      const { input, output, total, messagesWithUsage } = a.tokenTotals;
      return <>{kpis(['Input tokens', compact(messagesWithUsage ? input : undefined)], ['Output tokens', compact(messagesWithUsage ? output : undefined)], ['Total tokens', compact(messagesWithUsage ? total : undefined)])}
        {grid(plot(t, t('Token breakdown'), [[t('Input tokens'), input], [t('Output tokens'), output]], 'doughnut'), trend('Daily tokens', a.dailyTokens))}</>;
    }
    case 'Consumption:Cost': return <>{kpis(['Estimated cost', cost(a.messagesWithCost ? a.totalCost : undefined)])}{grid(
      plot(t, t('Daily cost'), timeline(a.dailyCost), 'line', t('Reported cost'), [], cost),
      plot(t, t('Top conversations by cost'), rankedConversations('cost'), 'bar', t('Reported cost'), [], cost))}</>;
    case 'Consumption:Models': return <ModelsCostPanel a={a} t={t} />;
    case 'Consumption:Outliers': return grid(...(['tokens', 'cost'] as const).map(metric => <UsageTable t={t} title={metric === 'tokens' ? 'Largest token usage' : 'Largest cost'}
      columns={['Conversation', 'Tokens', 'Cost', 'Model / Agent']} rows={a.messageFacts.filter(f => f[metric] > 0).sort((x, y) => y[metric] - x[metric])
        .slice(0, 12).map(f => [f.conversationName, compact(f.tokens), cost(f.reportedCost), f.entityLabel ?? '—'])} />));
    case 'Performance:Summary': case 'Performance:TTFT': case 'Performance:Throughput': return <Performance a={a} view={view} t={t} />;
    case 'Tools:Tools': return <>{kpis(['Messages with tools', a.messagesWithTools])}{bars('Top tools', topToolStats(a.toolStats, 15).map(p => [p.label, p.count]))}</>;
    case 'Tools:States': {
      const top = topToolStats(a.toolStats, 15);
      return grid(breakdown('Tool states', a.toolStateCounts, true), plot(t, t('Tool outcomes'), top.map(p => [p.label, p.success]), 'bar', t('Success'),
        [{ name: t('Error'), values: top.map(p => p.error) }, { name: t('Pending'), values: top.map(p => p.pending) }]));
    }
    case 'Tools:Results': return breakdown('Tool result types', a.toolResultTypeCounts);
  }
}

function timeline(map: Map<string, number>, weights?: Map<string, number>): Point[] {
  const from = sortedMapEntries(map);
  if (from.length <= 60) return from;
  for (const width of [7, 4, 3, 2, 1, 0]) {
    const bins = new Map<string, [number, number]>();
    for (const [day, value] of from) {
      const key = width === 0 ? 'All' : width === 7 || width === 4 ? day.slice(0, width) : `${day.slice(0, width)}${'0'.repeat(4 - width)}s`;
      const [sum, n] = bins.get(key) ?? [0, 0]; const count = weights?.get(day) ?? 1;
      bins.set(key, [sum + value * count, n + count]);
    }
    if (bins.size <= 60) return [...bins].map(([key, [sum, n]]) => [key, weights ? sum / n : sum]);
  }
  return [];
}

function Performance({ a, view, t }: { a: UsageAnalytics; view: string; t: Translate }) {
  const facts = a.messageFacts.filter(f => f.role === 'assistant');
  const measured = facts.filter(f => f.ttft !== undefined || f.tps !== undefined);
  const metricValue = (n: number | undefined, unit: string) => n === undefined ? '—' : `${format(n, { maximumFractionDigits: 2 })} ${unit}`;
  function trend(metric: 'ttft' | 'tps') {
    const values = new Map<string, number>(), weights = new Map<string, number>();
    for (const f of measured) if (f.day && f[metric] !== undefined) {
      values.set(f.day, (values.get(f.day) ?? 0) + f[metric]!); weights.set(f.day, (weights.get(f.day) ?? 0) + 1);
    }
    for (const [day, sum] of values) values.set(day, sum / weights.get(day)!);
    return plot(t, t(metric === 'ttft' ? 'Time to first token' : 'Tokens per second'), timeline(values, weights), 'line');
  }
  if (view === 'Summary') {
    const ttft = summarizeMetric(measured.map(f => f.ttft)), tps = summarizeMetric(measured.map(f => f.tps));
    return <>{cards([[t('Average TTFT'), metricValue(ttft?.mean, 's')], [t('P95 TTFT'), metricValue(ttft?.p95, 's')],
      [t('Average throughput'), metricValue(tps?.mean, 'tok/s')], [t('Measured responses'), measured.length]])}{grid(trend('ttft'), trend('tps'))}</>;
  }
  const key = view === 'TTFT' ? 'ttft' : 'tps'; const unit = key === 'ttft' ? 's' : 'tok/s';
  const entities = new Map<string, { label: string; kind: string; values: number[] }>();
  for (const f of measured) if (f.entityKey && f.entityLabel && f.entityKind && f[key] !== undefined) {
    const id = `${f.entityKind}:${f.entityKey}`;
    const entity = entities.get(id) ?? { label: f.entityLabel, kind: f.entityKind, values: [] };
    entity.values.push(f[key]!); entities.set(id, entity);
  }
  const rows = [...entities.values()].map(({ values, ...entity }) => ({ ...entity, ...summarizeMetric(values)! })).sort((x, y) => y.count - x.count);
  return <>{grid(...(['model', 'agent'] as const).map(kind => plot(t, t(kind === 'model' ? 'Models' : 'Agents'),
    rows.filter(row => row.kind === kind).slice(0, 12).map(row => [row.label, row.mean]), 'bar', `${t('Average')} (${unit})`)))}
    <UsageTable t={t} columns={['Name', 'Responses', 'Average', 'Median', 'P95']} rows={rows.map(r => [r.label, format(r.count), metricValue(r.mean, unit), metricValue(r.median, unit), metricValue(r.p95, unit)])} /></>;
}

function UsageTable({ title, columns, rows, t, wide }: { title?: string; columns: string[]; rows: string[][]; t: Translate; wide?: boolean }) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(rows.length / 15);
  const current = Math.min(page, Math.max(0, pages - 1));
  return <div className="usage-table">
    {title && <h3>{t(title)}</h3>}
    {rows.length ? <div className={wide ? 'usage-wide-table' : undefined} tabIndex={wide ? 0 : undefined}><table aria-label={title && t(title)}><thead><tr>{columns.map(column => <th key={column} scope="col">{t(column)}</th>)}</tr></thead>
      <tbody>{rows.slice(current * 15, current * 15 + 15).map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
    </table></div> : <span>{t('No data')}</span>}
    {pages > 1 && <div className="usage-paging"><Button disabled={!current} onClick={() => setPage(current - 1)}>{t('Previous')}</Button>
      {current + 1} / {pages}<Button disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>{t('Next')}</Button></div>}
  </div>;
}

function MediaPanel({ data, retry, t }: { data: (MediaUsage | undefined)[]; retry: () => void; t: Translate }) {
  const labels = ['Images', 'Speech', 'Transcriptions', 'Videos'];
  const rows = data.map((item, i) => [t(labels[i]), format(item?.count), cost(item?.cost),
    item?.cost !== undefined && item.priced < item.count ? `${format(item.priced)} / ${format(item.count)}` : '—']);
  const video = data[3];
  return <div className="usage-content">
    {data.some(item => item === undefined) && <div role="alert">{t('Some media usage could not be loaded.')} <Button onClick={retry}>{t('Retry')}</Button></div>}
    <UsageTable t={t} columns={['Media', 'Count', 'Reported cost', 'Partial coverage']} rows={rows} />
    {grid(plot(t, t('Saved media'), data.flatMap((item, i) => item ? [[t(labels[i]), item.count] as const] : [])),
      plot(t, t('Video status'), video?.count ? [[t('Completed'), video.completed], [t('Pending'), video.pending], [t('Failed'), video.failed]] : []))}
  </div>;
}
