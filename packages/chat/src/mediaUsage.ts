export const mediaKinds = ['images', 'speech', 'transcriptions', 'videos'] as const;
export type MediaKind = typeof mediaKinds[number];
export type MediaUsage = { count: number; priced: number; cost?: number; completed: number; pending: number; failed: number };

const object = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const price = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const gateway = (value: unknown) => object(object(value)?.gateway);

// Same projection for IndexedDB records and cloud wire documents; no asset decoding.
export function mediaUsageRecord(kind: MediaKind, value: unknown): MediaUsage {
  const doc = object(value);
  const stat: MediaUsage = { count: 1, priced: 0, completed: 0, pending: 0, failed: 0 };
  function add(cost: number | undefined, count = 1) {
    if (cost === undefined) return;
    stat.priced += count;
    stat.cost = (stat.cost ?? 0) + cost;
  }
  if (kind === 'images') {
    const response = object(doc?.imageResponse);
    stat.count = array(response?.images).length;
    const metrics = gateway(response?.providerMetadata);
    const batch = price(metrics?.cost);
    if (stat.count && batch !== undefined) add(batch, stat.count);
    else for (const item of array(metrics?.images).slice(0, stat.count)) add(price(object(item)?.cost));
  } else if (kind === 'speech') add(price(doc?.gatewayCost));
  else if (kind === 'transcriptions') add(price(gateway(object(doc?.transcript)?.providerMetadata)?.cost));
  else {
    stat.completed = Number(doc?.status === 'completed');
    stat.pending = Number(doc?.status === 'pending');
    stat.failed = Number(doc?.status === 'error');
    add(price(doc?.gatewayCost) ?? price(gateway(doc?.providerMetadata)?.cost));
  }
  return stat;
}

export function sumMediaUsage(records: Iterable<MediaUsage>): MediaUsage {
  const total: MediaUsage = { count: 0, priced: 0, completed: 0, pending: 0, failed: 0 };
  for (const record of records) {
    total.count += record.count;
    total.priced += record.priced;
    total.completed += record.completed;
    total.pending += record.pending;
    total.failed += record.failed;
    if (record.cost !== undefined) total.cost = (total.cost ?? 0) + record.cost;
  }
  if (total.cost !== undefined && !Number.isFinite(total.cost)) delete total.cost;
  return total;
}
