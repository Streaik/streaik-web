import * as Menu from '@radix-ui/react-dropdown-menu';
import { GatewayError } from '@streaik/gateway';
import type { Gateway, RemoteSkill } from '@streaik/gateway';
import { Tooltip } from '@streaik/themes';
import { useState } from 'react';
import { ChatIcon } from './ChatIcon';
import { useAppTranslation } from './i18n';
import { downloadSkillZip, useSkillAction } from './SkillDialogs';
import { defaultSkillVersion, exportSkillZip } from './skillBundles';
import type { LocalSkill } from './skillBundles';

type Source = { skill: LocalSkill } | { skill: RemoteSkill; gateway: Gateway };

async function listVersions(gateway: Gateway, skill: RemoteSkill, signal: AbortSignal) {
  const versions = new Set<string>();
  const cursors = new Set<string>();
  let after: string | undefined;
  do {
    try {
      const page = await gateway.listSkillVersions(skill.id, { limit: 50, after }, signal);
      for (const item of page.data) versions.add(item.version);
      if (!page.has_more || !page.last_id || cursors.has(page.last_id)) break;
      after = page.last_id;
      cursors.add(after);
    } catch (error) {
      // Some providers expose the default ZIP but don't expose a version list.
      const knownMultiple = skill.default_version && skill.latest_version && skill.default_version !== skill.latest_version;
      if (!after && !knownMultiple && error instanceof GatewayError && [403, 404, 405, 501].includes(error.httpStatus ?? 0)) break;
      throw error;
    }
  } while (after);
  return [...versions];
}

export function SkillCardDownload({ source, container }: { source: Source; container: HTMLDivElement | null }) {
  const { t } = useAppTranslation();
  const { busy, error, run } = useSkillAction();
  const [open, setOpen] = useState(false);
  const [remoteVersions, setRemoteVersions] = useState<string[]>([]);
  const remote = 'gateway' in source;
  const versions = remote ? remoteVersions : source.skill.versions.toReversed().map(item => String(item.version));
  const defaultVersion = remote ? source.skill.default_version : String(source.skill.defaultVersion);
  const label = t('Download');

  async function download(version: string | undefined, signal: AbortSignal) {
    if ('gateway' in source) {
      const zip = await source.gateway.downloadSkill(source.skill.id, version, signal);
      signal.throwIfAborted();
      downloadSkillZip(zip, `${source.skill.name}${version ? `-${version}` : ''}`);
    } else {
      const selected = version === undefined ? defaultSkillVersion(source.skill) : source.skill.versions.find(item => String(item.version) === version);
      if (!selected) return;
      const zip = await exportSkillZip(selected);
      signal.throwIfAborted();
      downloadSkillZip(zip, `${selected.metadata.name}-v${selected.version}`);
    }
  }

  function changeOpen(next: boolean) {
    if (!next || !('gateway' in source)) { setOpen(next); return; }
    const { gateway, skill } = source;
    void run(async signal => {
      const choices = await listVersions(gateway, skill, signal);
      signal.throwIfAborted();
      if (choices.length > 1) { setRemoteVersions(choices); setOpen(true); }
      else await download(undefined, signal);
    });
  }

  const button = { type: 'button' as const, className: 'chat-row-button', 'aria-label': label, 'aria-busy': busy || undefined };
  return <>
    {remote || versions.length > 1 ? <Menu.Root modal={false} open={open} onOpenChange={changeOpen}>
      <Tooltip content={label} visualOnly><Menu.Trigger {...button}><ChatIcon name="download" /></Menu.Trigger></Tooltip>
      {container && <Menu.Portal container={container}>
        <Menu.Content className="chat-menu skill-download-menu" align="end" sideOffset={4} collisionPadding={8}>
          {versions.map(version => <Menu.Item key={version} className="chat-menu-item"
            onSelect={() => void run(signal => download(version, signal))}>
            {remote ? version : `v${version}`}{version === defaultVersion ? ` (${t('Default')})` : ''}
          </Menu.Item>)}
        </Menu.Content>
      </Menu.Portal>}
    </Menu.Root> : <Tooltip content={label} visualOnly><button {...button} onClick={() => void run(signal => download(undefined, signal))}>
      <ChatIcon name="download" />
    </button></Tooltip>}
    {error && <p className="chat-error skill-download-error" role="alert">{t(error)}</p>}
  </>;
}
