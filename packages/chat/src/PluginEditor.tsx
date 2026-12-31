import { Button } from '@streaik/themes';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  editPlugin, parsePluginManifest, pluginAttachments, mcpSchemaFor, pluginIconPath, pluginSchema, validatePluginAttachments, validatePluginServer,
} from './agentPlugins';
import type { AgentPlugin, InstalledPlugin } from './agentPlugins';
import { ChatIcon } from './ChatIcon';
import { PluginIcon, pngThumbnail } from './PluginIcon';
import { DialogTabs } from './DialogTabs';
import { useAppTranslation } from './i18n';
import type { McpServerRecord } from './mcpConfiguration';
import { SkillDialog, skillError } from './SkillDialogs';
import { defaultSkillVersion } from './skillBundles';
import type { LocalSkill, SkillBundle, SkillFile } from './skillBundles';

const sections = [
  ['general', 'General'], ['author', 'Author'], ['keywords', 'Keywords'],
  ['skills', 'Skills'], ['model-context', 'Model Context'], ['files', 'Files'],
] as const;
type Tab = typeof sections[number][0];
type ServerEntry = AgentPlugin['servers'][number];

function downloadAttachment({ path, data }: SkillFile) {
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url; link.download = path.split('/').at(-1)!;
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function PluginEditor({ plugin, skills, installedMcp, save, close }: {
  plugin?: InstalledPlugin; skills: readonly LocalSkill[]; installedMcp: readonly McpServerRecord[];
  save: (value: AgentPlugin) => Promise<void>; close: () => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const [tab, setTab] = useState<Tab>('general');
  const [manifest, setManifest] = useState<AgentPlugin['manifest']>(() => plugin?.manifest ?? { $schema: pluginSchema, name: '' });
  const [keyword, setKeyword] = useState('');
  const [bundles, setBundles] = useState<SkillBundle[]>(plugin?.skills ?? []);
  const [skillId, setSkillId] = useState('');
  const [skillVersion, setSkillVersion] = useState<number>();
  const [servers, setServers] = useState<ServerEntry[]>(plugin?.servers ?? []);
  const [serverName, setServerName] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [editingServer, setEditingServer] = useState<ServerEntry>();
  const [attachments, setAttachments] = useState(() => pluginAttachments(plugin));
  const [folder, setFolder] = useState('');
  const [error, setError] = useState<{ message: string }>();
  const [saving, setSaving] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const iconInput = useRef<HTMLInputElement>(null);
  const icon = attachments.find(file => file.path === pluginIconPath);
  const panels = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => { if (panels.current) panels.current.scrollTop = 0; }, [tab]);
  useEffect(() => { if (error) alert.current?.focus(); }, [error]);

  const selected = skills.find(skill => skill.id === skillId);
  const field = <K extends keyof AgentPlugin['manifest'],>(key: K, value: AgentPlugin['manifest'][K]) => {
    setManifest(previous => ({ ...previous, [key]: value }));
  };

  function withKeyword(draft: string) {
    const value = draft.trim();
    return value && !manifest.keywords?.includes(value) ? [...(manifest.keywords ?? []), value] : manifest.keywords;
  }

  function report(issue: unknown, section?: Tab) {
    if (section) setTab(section);
    setError({ message: skillError(issue) });
  }

  function withServer() {
    if (!editingServer && !serverName.trim() && !serverUrl.trim()) return servers;
    const key = serverName.trim() || 'server';
    if (servers.some(entry => entry !== editingServer && entry[0] === key)) throw new Error('An MCP server with this name already exists.');
    const original = editingServer?.[1];
    const server = validatePluginServer({ ...(original?.type === 'streamable-http' ? original : {}), type: 'streamable-http', url: serverUrl.trim() }, manifest.$schema);
    const entry: ServerEntry = [key, server];
    return editingServer ? servers.map(item => item === editingServer ? entry : item) : [...servers, entry];
  }

  function resetServer() {
    setEditingServer(undefined); setServerName(''); setServerUrl('');
  }

  function addFiles(files: File[]) {
    if (!files.length || saving) return;
    const prefix = folder.trim();
    const next = [...attachments, ...files.map(data => ({ path: prefix ? `${prefix}/${data.name}` : data.name, data }))];
    try {
      validatePluginAttachments(next, plugin);
      setAttachments(next); setError(undefined);
    } catch (issue) { report(issue, 'files'); }
  }

  async function replaceIcon(data?: File) {
    if (saving) return;
    setSaving(true);
    try {
      const next = attachments.filter(file => file.path !== pluginIconPath);
      if (data) {
        if (!await pngThumbnail(data).catch(() => undefined)) throw new Error('Choose a valid PNG up to 4 MiB and 4096 × 4096 pixels.');
        next.push({ path: pluginIconPath, data });
      }
      validatePluginAttachments(next, plugin);
      setAttachments(next); setError(undefined);
    } catch (issue) { report(issue, 'general'); }
    finally { setSaving(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError(undefined); setSaving(true);
    let section: Tab | undefined = 'general';
    try {
      const nextManifest = { ...manifest, name: manifest.name.trim() };
      for (const key of ['description', 'version', 'homepage', 'repository', 'license', 'displayName', 'privacyPolicyUrl', 'termsOfServiceUrl'] as const) {
        if (!nextManifest[key]?.trim() && nextManifest[key] !== plugin?.manifest[key]) delete nextManifest[key];
      }
      const author = { ...manifest.author };
      for (const key of ['name', 'email', 'url'] as const) if (!author[key]?.trim()) delete author[key];
      if (Object.keys(author).length) nextManifest.author = author;
      else delete nextManifest.author;
      const keywords = withKeyword(keyword);
      if (keywords?.length) nextManifest.keywords = keywords;
      else delete nextManifest.keywords;
      const validated = parsePluginManifest(nextManifest, []);

      section = 'model-context';
      const entries = withServer();
      const keepEmptyMcp = plugin?.servers.length === 0 && plugin.files.some(file => file.path === 'mcp.json');
      const mcp = entries.length || keepEmptyMcp ? { $schema: mcpSchemaFor(manifest.$schema), mcpServers: Object.fromEntries(entries) } : undefined;
      section = 'files'; // Archive path and size checks cover the assembled package, including its generated files.
      const value = await editPlugin(validated, bundles, mcp, plugin, attachments);
      section = undefined;
      await save(value);
      close();
    } catch (issue) { report(issue, section); setSaving(false); }
  }

  const panel = (key: Tab, content: ReactNode) => <section role="tabpanel" id={`${id}-${key}-panel`}
    aria-labelledby={`${id}-${key}-tab`} hidden={tab !== key}>
    <fieldset className="skill-fields plugin-fields" disabled={saving}>{content}</fieldset>
  </section>;

  return <SkillDialog title={t('Plugin')} onClose={close}>
    <form className="agent-form" noValidate onSubmit={event => void submit(event)}>
      <DialogTabs id={id} label={t('Plugin sections')} className="catalog-tabs" value={tab} onChange={setTab}
        tabs={sections.map(([key, label]) => [key, t(label)])} />
      <div className="agent-panels" ref={panels}>
        {panel('general', <>
          <label>{t('Name')}<input required value={manifest.name} maxLength={64} placeholder="weekly-digest" onChange={event => field('name', event.currentTarget.value)} /></label>
          {manifest.$schema === pluginSchema && <>
            <label>{t('Display name')}<input value={manifest.displayName ?? ''} onChange={event => field('displayName', event.currentTarget.value)} /></label>
            <div className="plugin-row-actions">
              <PluginIcon data={icon?.data} fallback={<ChatIcon name="plugins" />} />
              <input ref={iconInput} hidden type="file" accept="image/png,.png" aria-label={t('Plugin icon')} onChange={event => {
                const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
                if (file) void replaceIcon(file);
              }} />
              <Button type="button" onClick={() => iconInput.current?.click()}>{t(icon ? 'Replace PNG' : 'Upload PNG')}</Button>
              {icon && <Button type="button" variant="subtle" onClick={() => void replaceIcon()}>{t('Remove icon')}</Button>}
            </div>
          </>}
          <label>{t('Description')}<textarea rows={3} value={manifest.description ?? ''} onChange={event => field('description', event.currentTarget.value)} /></label>
          <label>{t('Version')}<input value={manifest.version ?? ''} placeholder="1.0.0" onChange={event => field('version', event.currentTarget.value)} /></label>
          <label>{t('Homepage')}<input type="url" value={manifest.homepage ?? ''} onChange={event => field('homepage', event.currentTarget.value)} /></label>
          <label>{t('Repository')}<input type="url" value={manifest.repository ?? ''} onChange={event => field('repository', event.currentTarget.value)} /></label>
          <label>{t('License')}<input value={manifest.license ?? ''} placeholder="MIT" onChange={event => field('license', event.currentTarget.value)} /></label>
        </>)}
        {panel('author', <>
          <label>{t('Author name')}<input autoComplete="off" value={manifest.author?.name ?? ''} onChange={event => field('author', { ...manifest.author, name: event.currentTarget.value })} /></label>
          <label>{t('Author email')}<input type="email" autoComplete="off" value={manifest.author?.email ?? ''} onChange={event => field('author', { ...manifest.author, email: event.currentTarget.value })} /></label>
          <label>{t('Author URL')}<input type="url" value={manifest.author?.url ?? ''} onChange={event => field('author', { ...manifest.author, url: event.currentTarget.value })} /></label>
          {manifest.$schema === pluginSchema && <>
            <label>{t('Privacy policy')}<input inputMode="url" value={manifest.privacyPolicyUrl ?? ''} onChange={event => field('privacyPolicyUrl', event.currentTarget.value)} /></label>
            <label>{t('Terms of service')}<input inputMode="url" value={manifest.termsOfServiceUrl ?? ''} onChange={event => field('termsOfServiceUrl', event.currentTarget.value)} /></label>
          </>}
        </>)}
        {panel('keywords', <>
          <div className="plugin-inline">
            <label>{t('Keyword')}<input value={keyword} onChange={event => setKeyword(event.currentTarget.value)} onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault(); field('keywords', withKeyword(keyword)); setKeyword('');
            }} /></label>
            <Button type="button" disabled={!keyword.trim()} onClick={() => {
              field('keywords', withKeyword(keyword)); setKeyword('');
            }}>{t('Add keyword')}</Button>
          </div>
          {!!manifest.keywords?.length && <ul className="plugin-keywords">{manifest.keywords.map((value, index) => <li key={index}>
            <span>{value}</span><Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: value })}
              onClick={() => field('keywords', manifest.keywords?.filter((_, i) => index !== i))}><ChatIcon name="close" /></Button>
          </li>)}</ul>}
        </>)}
        {panel('skills', <>
          <p className="agent-hint">{t('Selected skill versions are copied into this plugin, including their files.')}</p>
          {bundles.length > 0 && <ul className="plugin-list">{bundles.map(bundle => <li key={bundle.metadata.name}>
            <span>{bundle.metadata.name}</span><Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: bundle.metadata.name })}
              onClick={() => setBundles(bundles.filter(item => item !== bundle))}><ChatIcon name="trash" /></Button>
          </li>)}</ul>}
          {skills.length > 0 && <div className="plugin-inline">
            <label>{t('Local skill')}<select value={skillId} onChange={event => {
              const value = event.currentTarget.value; setSkillId(value); setSkillVersion(skills.find(skill => skill.id === value)?.defaultVersion);
            }}><option value="">{t('Select a skill')}</option>{skills.map(skill => <option key={skill.id} value={skill.id}>{defaultSkillVersion(skill).metadata.name}</option>)}</select></label>
            {selected && <label>{t('Skill version')}<select value={skillVersion} onChange={event => setSkillVersion(Number(event.currentTarget.value))}>
              {selected.versions.map(item => <option key={item.version} value={item.version}>{item.version}</option>)}
            </select></label>}
            <Button type="button" disabled={!selected} onClick={() => {
              const bundle = selected?.versions.find(item => item.version === skillVersion);
              if (!bundle) return;
              setBundles([...bundles.filter(item => item.metadata.name !== bundle.metadata.name), bundle]); setSkillId('');
            }}>{t('Add skill')}</Button>
          </div>}
          {skills.length === 0 && bundles.length === 0 && <p className="agent-hint">{t('Create or import a skill in Skills to add it here.')}</p>}
        </>)}
        {panel('model-context', <>
          <p className="agent-hint">{t('Add an endpoint without credentials. Streaik connects when you enable the plugin in Chat Settings.')}</p>
          {servers.length > 0 && <ul className="plugin-list">{servers.map(entry => {
            const [name, server] = entry;
            return <li key={name}>
              <div><strong>{name}</strong>
                {server.type === 'streamable-http' ? <span className="agent-hint">{server.url}</span> :
                  <span className="agent-hint">{t('{{transport}} is not supported in the browser.', { transport: server.type })}</span>}
              </div>
              <div className="plugin-row-actions">
                {server.type === 'streamable-http' && <Button type="button" variant="subtle" aria-label={t('Edit {{name}}', { name })}
                  onClick={() => { setEditingServer(entry); setServerName(name); setServerUrl(server.url); setError(undefined); }}><ChatIcon name="edit" /></Button>}
                <Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name })} onClick={() => {
                  setServers(servers.filter(item => item !== entry)); if (editingServer === entry) resetServer(); setError(undefined);
                }}><ChatIcon name="trash" /></Button>
              </div>
            </li>;
          })}</ul>}
          {installedMcp.length > 0 && !editingServer && <label>{t('Use an installed MCP endpoint')}<select value="" onChange={event => {
            const record = installedMcp.find(item => item.id === event.currentTarget.value);
            if (record) { setServerUrl(record.endpoint); setServerName(record.title); }
          }}><option value="">{t('Select a server')}</option>{installedMcp.map(record => <option key={record.id} value={record.id}>{record.title}</option>)}</select></label>}
          <div className="plugin-inline">
            <label>{t('Server name')}<input value={serverName} onChange={event => setServerName(event.currentTarget.value)} /></label>
            <label>{t('Endpoint URL')}<input type="url" value={serverUrl} placeholder="https://example.com/mcp" onChange={event => setServerUrl(event.currentTarget.value)} /></label>
            {editingServer && <Button type="button" onClick={() => { resetServer(); setError(undefined); }}>{t('Cancel server edit')}</Button>}
            <Button type="button" disabled={!serverUrl.trim()} onClick={() => {
              try { setServers(withServer()); resetServer(); setError(undefined); } catch (issue) { report(issue, 'model-context'); }
            }}>{t(editingServer ? 'Update server' : 'Add server')}</Button>
          </div>
        </>)}
        {panel('files', <>
          <p className="agent-hint">{t('Add supporting files such as documentation or images. Skills and plugin configuration are managed in their own tabs.')}</p>
          <div className="plugin-inline">
            <label>{t('Destination folder (optional)')}<input placeholder="docs" value={folder} onChange={event => setFolder(event.currentTarget.value)} /></label>
            <input ref={fileInput} hidden type="file" multiple aria-label={t('Package attachments')} onChange={event => {
              addFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = '';
            }} />
            <Button type="button" onClick={() => fileInput.current?.click()}>{t('Choose files')}</Button>
          </div>
          {attachments.length > 0 ? <ul className="plugin-list">{attachments.map(file => <li key={file.path}>
            <span>{file.path}</span><div className="plugin-row-actions">
              <Button type="button" variant="subtle" aria-label={t('Download {{name}}', { name: file.path })} onClick={() => downloadAttachment(file)}><ChatIcon name="download" /></Button>
              <Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: file.path })} onClick={() => {
                setAttachments(attachments.filter(item => item !== file)); setError(undefined);
              }}><ChatIcon name="trash" /></Button>
            </div>
          </li>)}</ul> : <p className="agent-hint">{t('No package attachments.')}</p>}
        </>)}
      </div>
      {error && <p ref={alert} className="chat-error agent-save-error" role="alert" tabIndex={-1}>{t(error.message)}</p>}
      <div className="agent-actions"><Button type="button" disabled={saving} onClick={close}>{t('Cancel')}</Button>
        <Button type="submit" disabled={saving} variant="primary">{t(saving ? 'Saving…' : plugin ? 'Save' : 'Create')}</Button></div>
    </form>
  </SkillDialog>;
}
