export function formatCost(value?: number, locales?: string | string[]) {
  if (value === undefined || !Number.isFinite(value)) return '—';
  if (value > 0 && value < 0.005) return `${(0).toLocaleString(locales, { minimumFractionDigits: 2 })}>`;
  return value.toLocaleString(locales, { maximumFractionDigits: 2 });
}
