import { Select, Switch, Tooltip } from '@streaik/themes';
import { useToolMethodOptions } from './AgentToolControls';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import { toolCallers } from './toolConfiguration';
import type { ToolCaller, ToolOptions } from './toolConfiguration';

export type ToolConfigurationRow = { key: string; configKey?: string; label: string; source: string; options: ToolOptions; namespace?: string; usageSupported?: boolean; asyncSupported?: boolean };

export function ToolConfigurationEditor({ rows, onChange, namespaces, disabled, usageSupported = true }: {
  rows: readonly ToolConfigurationRow[];
  onChange: (keys: readonly string[], patch: ToolOptions) => void;
  namespaces?: { checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean };
  disabled?: boolean; usageSupported?: boolean;
}) {
  const { t } = useAppTranslation();
  const callerOptions = useToolMethodOptions();
  const sorted = [...rows].sort((a, b) => (a.namespace ?? '').localeCompare(b.namespace ?? '') || a.label.localeCompare(b.label));
  const all = t('All tools');
  const allKeys = sorted.map(row => row.configKey ?? row.key);
  const usageRows = sorted.filter(row => row.usageSupported ?? usageSupported);
  const asyncRows = sorted.filter(row => row.asyncSupported);
  const allCallers = toolCallers.filter(caller => usageRows.every(row => row.options.allowed_callers?.includes(caller)));
  function callers(label: string, values: readonly ToolCaller[], keys: readonly string[]) {
    const name = t('Method for {{tool}}', { tool: label });
    return <Select multiple label={name} value={values} options={callerOptions} disabled={disabled}
      placeholder="" search={false} onValueChange={next => {
        onChange(keys, { allowed_callers: next.filter((value): value is ToolCaller => toolCallers.some(caller => caller === value)) });
      }} />;
  }
  function search(label: string, checked: boolean, keys: readonly string[]) {
    return <Switch label={t('Search for {{tool}}', { tool: label })} hideLabel checked={checked}
      disabled={disabled} onCheckedChange={defer_loading => onChange(keys, { defer_loading })} />;
  }
  function asynchronous(label: string, checked: boolean, keys: readonly string[]) {
    return <Switch label={`${t('Async')}: ${label}`} hideLabel checked={checked}
      disabled={disabled} onCheckedChange={on => onChange(keys, { async: on ? true : undefined })} />;
  }
  return <div className="tool-config-editor">
    {namespaces && <Switch className="tool-config-namespaces" label={t('Namespace')} checked={namespaces.checked}
      disabled={disabled || namespaces.disabled} onCheckedChange={namespaces.onChange} />}
    {!sorted.length ? <p>{t('No tools enabled.')}</p> : <table className="tool-config-table">
      <thead><tr><th scope="col">{t('Tool')}</th>{usageRows.length > 0 && column('Method', 'console')}
        {column('Search', 'search')}{column('Async', 'timer')}</tr></thead>
      <tbody>
        <tr><th scope="row">{all}</th>{usageRows.length > 0 && <td>{callers(all, allCallers, usageRows.map(row => row.configKey ?? row.key))}</td>}
          <td>{search(all, sorted.every(row => row.options.defer_loading === true), allKeys)}</td>
          <td>{asyncRows.length > 0 && asynchronous(all, asyncRows.every(row => row.options.async === true), asyncRows.map(row => row.configKey ?? row.key))}</td></tr>
        {sorted.map((row, index) => <tr key={row.key}>
          <th scope="row">{row.namespace && row.namespace !== sorted[index - 1]?.namespace && <small>{t('Namespace')}: {row.namespace}</small>}
            {row.label}<small>{row.source}</small>
          </th>{usageRows.length > 0 && <td>{(row.usageSupported ?? usageSupported) && callers(row.label, row.options.allowed_callers ?? [], [row.configKey ?? row.key])}</td>}
          <td>{search(row.label, row.options.defer_loading === true, [row.configKey ?? row.key])}</td>
          <td>{row.asyncSupported && asynchronous(row.label, row.options.async === true, [row.configKey ?? row.key])}</td>
        </tr>)}
      </tbody>
    </table>}
  </div>;

  function column(label: 'Method' | 'Search' | 'Async', icon: 'console' | 'search' | 'timer') {
    const text = t(label);
    return <th scope="col" aria-label={text}>
      <Tooltip content={text} visualOnly><span><ChatIcon name={icon} /></span></Tooltip>
    </th>;
  }
}
