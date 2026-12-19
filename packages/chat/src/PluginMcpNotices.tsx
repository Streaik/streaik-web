import { Button } from '@streaik/themes';
import { useState } from 'react';
import { useAppTranslation } from './i18n';
import type { PluginMcpIssue, usePluginMcp } from './usePluginMcp';

export function PluginMcpNotices({ mcp, locked }: { mcp: ReturnType<typeof usePluginMcp>; locked: boolean }) {
  return mcp.issues.map(issue => <PluginMcpNotice key={`${issue.key}:${issue.kind}`} issue={issue} mcp={mcp} locked={locked} />);
}

function PluginMcpNotice({ issue, mcp, locked }: { issue: PluginMcpIssue; mcp: ReturnType<typeof usePluginMcp>; locked: boolean }) {
  const { t } = useAppTranslation();
  const [credential, setCredential] = useState<{ name: string; value: string; error?: string }>();
  return <div className="chat-notice">{issue.kind === 'credentials' ? <>
    <span role="status">{t('{{name}} requires credentials.', { name: issue.name })}</span>{' '}
    {!credential ? <Button type="button" variant="subtle" disabled={locked}
      onClick={() => setCredential({ name: 'Authorization', value: '' })}>{t('Add credentials')}</Button>
      : <form className="skill-fields" onSubmit={event => {
        event.preventDefault();
        if (locked) return;
        try { mcp.configure(issue.key, credential.name, credential.value); setCredential(undefined); }
        catch (error) { setCredential({ ...credential, error: (error as Error).message }); }
      }}>
        <p className="agent-hint">{t('Credentials are sent only to {{endpoint}} and kept for this browser session.', { endpoint: issue.endpoint })}</p>
        <label>{t('Header name')}<input value={credential.name} onChange={event => setCredential({ ...credential, name: event.currentTarget.value })} /></label>
        <label>{t('Header value')}<input type="password" autoComplete="off" value={credential.value}
          onChange={event => setCredential({ ...credential, value: event.currentTarget.value })} /></label>
        {credential.error && <p className="chat-error" role="alert">{t(credential.error)}</p>}
        <div className="plugin-inline"><Button type="button" onClick={() => setCredential(undefined)}>{t('Cancel')}</Button>
          <Button type="submit" variant="primary" disabled={locked || !credential.value.trim()}>{t('Connect')}</Button></div>
      </form>}
  </> : <details><summary>{t('MCP connection diagnostics')}</summary>
    <p>{t('Could not connect to {{name}}. Check the endpoint and its browser access settings.', { name: issue.name })}</p>
    <Button type="button" disabled={locked} onClick={() => mcp.retry(issue.key)}>{t('Retry connection')}</Button>
  </details>}</div>;
}
