import type { UsageMessageFact } from './usageAnalytics.ts';

type Totals = { requests: number; reported: number; spend: number; pairedCost: number; pairedTokens: number };
const totals = (): Totals => ({ requests: 0, reported: 0, spend: 0, pairedCost: 0, pairedTokens: 0 });

function add(target: Totals, fact: UsageMessageFact) {
  target.requests++;
  if (fact.reportedCost === undefined) return;
  target.reported++;
  target.spend += fact.reportedCost;
  if (Number.isFinite(fact.tokens) && fact.tokens > 0) {
    target.pairedTokens += fact.tokens;
    target.pairedCost += fact.reportedCost;
  }
}

function metrics({ requests, reported, spend, pairedCost, pairedTokens }: Totals) {
  return {
    requests, reported,
    cost: reported ? spend : undefined,
    average: reported ? spend / reported : undefined,
    perMillion: pairedTokens > 0 ? pairedCost / pairedTokens * 1_000_000 : undefined,
    coverage: requests ? reported / requests : undefined,
  };
}

export function modelCosts(facts: readonly UsageMessageFact[]) {
  const total = totals();
  const groups = new Map<string, { totals: Totals; byDay: Map<string, number> }>();
  for (const fact of facts) {
    if (fact.entityKind !== 'model' || !fact.modelKey) continue;
    let group = groups.get(fact.modelKey);
    if (!group) groups.set(fact.modelKey, group = { totals: totals(), byDay: new Map() });
    add(total, fact);
    add(group.totals, fact);
    if (fact.day && fact.reportedCost !== undefined) {
      group.byDay.set(fact.day, (group.byDay.get(fact.day) ?? 0) + fact.reportedCost);
    }
  }
  const rows = [...groups].map(([model, group]) => ({ model, ...metrics(group.totals),
    share: group.totals.reported && total.spend > 0 ? group.totals.spend / total.spend : undefined,
    byDay: group.byDay,
  })).sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || (a.model < b.model ? -1 : 1));
  return { total: metrics(total), rows };
}

export function costTimeline(rows: readonly { model: string; byDay: ReadonlyMap<string, number> }[]) {
  const days = [...new Set(rows.flatMap(row => [...row.byDay.keys()]))].sort();
  let bucket = (day: string) => day;
  let labels = days;
  for (const width of [7, 4, 3, 2, 1, 0]) {
    if (labels.length <= 60) break;
    bucket = day => width === 0 ? '—' : width >= 4 ? day.slice(0, width) : `${day.slice(0, width).padEnd(4, '0')}s`;
    labels = [...new Set(days.map(bucket))];
  }
  const series = rows.map(({ model, byDay }) => {
    const sums = new Map<string, number>();
    for (const [day, value] of byDay) {
      const key = bucket(day);
      sums.set(key, (sums.get(key) ?? 0) + value);
    }
    // Cumulative reported spend: an unreported period adds nothing, not a free request.
    let running = 0;
    return { name: model, values: labels.map(label => running += sums.get(label) ?? 0) };
  });
  return { labels, series };
}
