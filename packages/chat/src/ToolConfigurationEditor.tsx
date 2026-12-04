import { Select, Switch } from '@streaik/themes';
import { useAppTranslation, useSelectSearch } from './i18n';
import { toolCallers } from './toolConfiguration';
import type { ToolCaller, ToolOptions } from './toolConfiguration';

export type ToolConfigurationRow = { key: string; label: string; source: string; options: ToolOptions; namespace?: string };
const labels = { direct: 'Direct', programmatic: 'Programmatic' } as const;

export function ToolConfigurationEditor({ rows, onChange, namespaces, disabled, deferLoadingDisabled, usageSupported = true }: {
  rows: readonly ToolConfigurationRow[];
  onChange: (keys: readonly string[], patch: ToolOptions) => void;
  namespaces?: { checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean };
  disabled?: boolean; deferLoadingDisabled?: boolean; usageSupported?: boolean;
}) {
  const { t } = useAppTranslation();
  const selectSearch = useSelectSearch();
  const sorted = [...rows].sort((a, b) => (a.namespace ?? '').localeCompare(b.namespace ?? '') || a.label.localeCompare(b.label));
  const all = t('All tools');
  const allKeys = sorted.map(row => row.key);
  const allCallers = toolCallers.filter(caller => sorted.every(row => row.options.allowed_callers?.includes(caller)));
  const callerOptions = toolCallers.map(value => ({ value, label: t(labels[value]) }));
  function callers(label: string, values: readonly ToolCaller[], keys: readonly string[]) {
    const name = t('Usage method for {{tool}}', { tool: label });
    return <Select multiple label={name} value={values} options={callerOptions} disabled={disabled}
      placeholder={t('Select...')} search={selectSearch(name)} onValueChange={next => {
        onChange(keys, { allowed_callers: next.filter((value): value is ToolCaller => toolCallers.some(caller => caller === value)) });
      }} />;
  }
  function search(label: string, checked: boolean, keys: readonly string[]) {
    return <Switch label={t('Search for {{tool}}', { tool: label })} hideLabel checked={!deferLoadingDisabled && checked}
      disabled={disabled || deferLoadingDisabled} onCheckedChange={defer_loading => onChange(keys, { defer_loading })} />;
  }
  return <div className="tool-config-editor">
    {namespaces && <Switch className="tool-config-namespaces" label={t('Use namespaces')} checked={namespaces.checked}
      disabled={disabled || namespaces.disabled} onCheckedChange={namespaces.onChange} />}
    {!sorted.length ? <p>{t('No tools enabled.')}</p> : <table className="tool-config-table">
      <thead><tr><th scope="col">{t('Tool')}</th>{usageSupported && <th scope="col">{t('Usage method')}</th>}<th scope="col">{t('Search')}</th></tr></thead>
      <tbody>
        <tr><th scope="row">{all}</th>{usageSupported && <td>{callers(all, allCallers, allKeys)}</td>}
          <td>{search(all, sorted.every(row => row.options.defer_loading === true), allKeys)}</td></tr>
        {sorted.map((row, index) => <tr key={row.key}>
          <th scope="row">{row.namespace && row.namespace !== sorted[index - 1]?.namespace && <small>{t('Namespace')}: {row.namespace}</small>}
            {row.label}<small>{row.source}</small>
          </th>{usageSupported && <td>{callers(row.label, row.options.allowed_callers ?? [], [row.key])}</td>}
          <td>{search(row.label, row.options.defer_loading === true, [row.key])}</td>
        </tr>)}
      </tbody>
    </table>}
  </div>;
}
