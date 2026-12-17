import { Button } from '@streaik/themes';
import { useAppTranslation } from '../../i18n';
import { Card, Choice, FieldGrid, ListField, Text, Toggle, setOption } from '../fields';
import type { OptionsEditor } from '../fields';
import type { NativeOptions, NativeValue } from '../settings';
import { list, object, toggleInclude, typedItem, updateTypedItem } from './options';
import { ResponseInclude } from './ResponseInclude';
import { ShellSkillPicker } from './ShellSkillPicker';
import type { ShellSkillCatalog } from './ShellSkillPicker';

function ContainerOptions({ value, onChange }: OptionsEditor) {
  const { t } = useAppTranslation();
  const network = object(value.network_policy);
  const secrets = list(network.domain_secrets);
  const setNetwork = (next?: NativeOptions) => onChange(setOption(value, 'network_policy', next));
  const setSecrets = (rows: readonly NativeValue[]) => setNetwork(setOption(network, 'domain_secrets', rows.length ? rows : undefined));
  return <>
    <FieldGrid>
      <Choice label="Container memory limit" value={value.memory_limit} choices={['1g', '4g', '16g', '64g']}
        onChange={next => onChange(setOption(value, 'memory_limit', next))} />
      <Choice label="Container network policy" value={network.type} choices={['disabled', 'allowlist']}
        onChange={type => setNetwork(type === 'allowlist' ? { ...network, type } : type ? { type } : undefined)} />
    </FieldGrid>
    {network.type === 'allowlist' && <>
      <ListField label="Allowed container domains" value={network.allowed_domains} onChange={next => setNetwork(setOption(network, 'allowed_domains', next))} />
      <p>{t('Domain secret values are sent to OpenAI for the configured domains and are never saved to browser storage.')}</p>
      {secrets.map((item, index) => {
        const secret = object(item);
        const edit = (key: string, next?: string) => setSecrets(secrets.map((row, i) => i === index ? setOption(secret, key, next) : row));
        return <fieldset key={index}><legend>{t('Domain secret {{index}}', { index: index + 1 })}</legend>
          <FieldGrid>
            <Text label="Secret domain" value={secret.domain} onChange={next => edit('domain', next)} />
            <Text label="Secret name" value={secret.name} onChange={next => edit('name', next)} />
          </FieldGrid>
          <label>{t('Secret value')}<input type="password" autoComplete="off" value={typeof secret.value === 'string' ? secret.value : ''}
            onChange={event => edit('value', event.currentTarget.value || undefined)} /></label>
          <div><Button variant="subtle" onClick={() => setSecrets(secrets.filter((_, i) => i !== index))}>{t('Remove secret')}</Button></div>
        </fieldset>;
      })}
      <div><Button variant="subtle" onClick={() => setSecrets([...secrets, {}])}>{t('Add domain secret')}</Button></div>
    </>}
  </>;
}

const clientSearch = {
  execution: 'client', description: 'Search the available tool catalog for tools that satisfy a goal.',
  parameters: { type: 'object', properties: { goal: { type: 'string', description: 'The capability or task to find tools for.' } },
    required: ['goal'], additionalProperties: false },
};

export function ExecutionTools({ value, onChange, shellSkills }: OptionsEditor & { shellSkills?: ShellSkillCatalog }) {
  const { t } = useAppTranslation();
  const tool = (kind: string) => typedItem(value.tools, kind);
  const setTool = (kind: string, next?: NativeOptions) => onChange(setOption(value, 'tools', updateTypedItem(value.tools, kind, next)));
  const code = tool('code_interpreter');
  const shell = tool('shell');
  const programmatic = !!tool('programmatic_tool_calling');
  const search = tool('tool_search');
  const video = tool('video_read');
  const environment = object(shell?.environment);
  const useContainerId = typeof code?.container === 'string';
  const callers = (kind: string, current: NativeOptions) => programmatic && <fieldset><legend>{t('Allowed callers')}</legend>
    <FieldGrid>
      {(['direct', 'programmatic'] as const).map(caller => <Toggle key={caller} label={caller === 'direct' ? 'Direct calls' : 'Programmatic calls'}
        checked={list(current.allowed_callers).includes(caller)} onChange={on => {
          const next = toggleInclude(current.allowed_callers, caller, on);
          setTool(kind, setOption(current, 'allowed_callers', next));
        }} />)}
    </FieldGrid>
  </fieldset>;
  const setProgrammatic = (on: boolean) => {
    let tools = updateTypedItem(value.tools, 'programmatic_tool_calling', on ? {} : undefined);
    for (const kind of ['shell', 'code_interpreter']) {
      const item = tool(kind);
      if (item) tools = updateTypedItem(tools, kind, setOption(item, 'allowed_callers', on ? ['direct', 'programmatic'] : undefined));
    }
    onChange(setOption(value, 'tools', tools));
  };
  return <>
    <Card title="Tool search">
      <Toggle label="Tool search" checked={!!search} onChange={on => setTool('tool_search', on ? {} : undefined)} />
      {search && <>
        <Choice label="Tool search execution" choices={{ hosted: 'Hosted', client: 'Client' }} value={search.execution ?? 'hosted'}
          onChange={mode => setTool('tool_search', mode === 'client' ? { ...search, ...clientSearch }
            : setOption(setOption(setOption(search, 'execution'), 'parameters'), 'description'))} />
      </>}
    </Card>
    <Card title="Video read">
      <Toggle label="Video read" checked={!!video} onChange={on => setTool('video_read', on ? { execution: 'server' } : undefined)} />
      {video && <Choice label="Execution" choices={{ server: 'Server', client: 'Client' }} value={video.execution ?? 'server'}
        onChange={execution => setTool('video_read', { ...video, execution: execution ?? 'server' })} />}
    </Card>
    <Card title="Programmatic tool calling">
      <Toggle label="Programmatic tool calling" checked={programmatic} onChange={setProgrammatic} />
    </Card>
    <Card title="Code interpreter">
      <Toggle label="Code interpreter" checked={!!code} onChange={on => setTool('code_interpreter', on ? {
        container: { type: 'auto' }, ...(programmatic && { allowed_callers: ['direct', 'programmatic'] }),
      } : undefined)} />
      {code && <>
        {callers('code_interpreter', code)}
        <FieldGrid>
          <Choice label="Code interpreter container" choices={{ auto: 'Automatic', reference: 'Existing container' }} value={useContainerId ? 'reference' : 'auto'}
            onChange={mode => setTool('code_interpreter', { ...code, container: mode === 'reference' ? '' : { type: 'auto' } })} />
          {useContainerId && <Text label="Code interpreter container ID" value={code.container}
            onChange={next => setTool('code_interpreter', { ...code, container: next ?? '' })} />}
        </FieldGrid>
        {useContainerId ? <p>{t('Use an existing container only on gateways that allow native container IDs. Shared-key gateways require signed references.')}</p>
          : <ContainerOptions value={object(code.container)} onChange={container => setTool('code_interpreter', { ...code, container })} />}
        <ResponseInclude value={value} onChange={onChange} name="code_interpreter_call.outputs" label="Include Code Interpreter outputs" />
      </>}
    </Card>
    <Card title="Shell">
      <Toggle label="Shell" checked={!!shell} onChange={on => setTool('shell', on ? {
        environment: { type: 'container_auto' }, ...(programmatic && { allowed_callers: ['direct', 'programmatic'] }),
      } : undefined)} />
      {shell && <>
        {callers('shell', shell)}
        <FieldGrid>
          <Choice label="Shell environment" value={environment.type} choices={{ container_auto: 'Automatic container',
            container_reference: 'Existing container', local: 'Local' }} onChange={type => setTool('shell', { ...shell,
            environment: { type: type ?? 'container_auto', ...(type !== 'local' && environment.skills && { skills: environment.skills }) } })} />
          {environment.type === 'container_reference' && <Text label="Shell container ID" value={environment.container_id}
            onChange={next => setTool('shell', { ...shell, environment: setOption(environment, 'container_id', next) })} />}
        </FieldGrid>
        {environment.type === 'local' ? <p role="status">{t('Local Shell is saved but not sent. Default Chat does not run commands on your device.')}</p>
          : environment.type === 'container_reference' ? <p role="status">{t('Existing Shell containers are saved but not sent. This route does not provide signed Shell container references.')}</p>
          : <>
            <ContainerOptions value={environment} onChange={next => setTool('shell', { ...shell, environment: next })} />
            {shellSkills && <ShellSkillPicker key={String(environment.type ?? 'container_auto')} catalog={shellSkills} value={environment}
              onChange={next => setTool('shell', { ...shell, environment: next })} />}
          </>}
      </>}
    </Card>
    <Card title="Apply Patch">
      <Toggle label="Apply Patch" checked={!!tool('apply_patch')} onChange={on => setTool('apply_patch', on ? {} : undefined)} />
    </Card>
  </>;
}
