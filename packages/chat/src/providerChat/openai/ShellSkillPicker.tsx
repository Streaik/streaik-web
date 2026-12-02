import { Button } from '@streaik/themes';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAppTranslation } from '../../i18n';
import type { LocalSkills } from '../../useLocalSkills';
import type { RemoteSkills } from '../../useRemoteSkills';
import { setOption } from '../fields';
import type { OptionsEditor } from '../fields';
import { list, object } from './options';
import { prepareShellSkill, shellSkillKey, shellSkillOptionKey, shellSkillOptions } from './shellSkills';

export type ShellSkillCatalog = {
  local: LocalSkills; remote: RemoteSkills; remoteSkillOff?: (id: string) => boolean; onBusyChange: (busy: boolean) => void;
};

export function ShellSkillPicker({ value, onChange, catalog: { local, remote, remoteSkillOff, onBusyChange } }: OptionsEditor & { catalog: ShellSkillCatalog }) {
  const { t } = useAppTranslation();
  const id = useId();
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController>(undefined);
  const latest = useRef({ value, onChange });
  const { online, needsLoad, cursor, busy, load, error, download, skills: remoteSkills } = remote;
  const loading = online && error === undefined && (busy || needsLoad || !!cursor);
  const options = useMemo(() => shellSkillOptions(local.ready ? local.skills : [], online ? remoteSkills : []),
    [local.ready, local.skills, online, remoteSkills]);
  const skills = list(value.skills);
  const selected = new Set(skills.map(shellSkillKey));
  const available = options.filter(option => !selected.has(shellSkillOptionKey(option)) &&
    ('bundle' in option || !remoteSkillOff?.(option.id)));

  useEffect(() => {
    if (loading && !busy) load(cursor);
  }, [loading, busy, cursor, load]);
  useLayoutEffect(() => { latest.current = { value, onChange }; });
  useLayoutEffect(() => {
    setAdding(false);
    setFailed(false);
    return () => {
      if (!pending.current) return;
      pending.current.abort();
      pending.current = undefined;
      onBusyChange(false);
    };
  }, [download, onBusyChange]);

  async function add(key: string) {
    const option = available.find(option => option.id === key);
    if (!option || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    onBusyChange(true);
    setAdding(true);
    setFailed(false);
    try {
      const skill = await prepareShellSkill(option, download, controller.signal);
      if (controller.signal.aborted) return;
      // Preserve Shell and provider edits made while the archive was being prepared.
      const { value, onChange } = latest.current;
      const items = list(value.skills);
      if (!items.some(item => shellSkillKey(item) === shellSkillKey(skill))) {
        onChange(setOption(value, 'skills', [...items, skill]));
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (pending.current === controller) {
        pending.current = undefined;
        setAdding(false);
        onBusyChange(false);
      }
    }
  }

  const placeholder = adding ? 'Adding skill…' : available.length ? 'Select a skill' : loading || !local.ready ? 'Loading skills…'
    : options.length ? 'Select a skill' : 'No skills found.';
  return <>
    <div className="chat-provider-select"><label htmlFor={id}>{t('Shell skills')}</label>
      <select id={id} value="" disabled={adding || !available.length} onChange={event => void add(event.currentTarget.value)}>
        <option value="">{t(placeholder)}</option>
        {available.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </div>
    {failed && <p role="alert">{t('Could not attach skill.')}</p>}
    {online && error !== undefined && <div className="chat-provider-actions">
      <p role="alert">{t('Could not load provider skills.')}</p>
      <Button variant="subtle" onClick={() => load(cursor)}>{t('Retry')}</Button>
    </div>}
    {skills.length > 0 && <ul className="chat-shell-skills">
      {skills.map((item, index) => {
        const { name, skill_id } = object(item);
        const label = options.find(option => shellSkillOptionKey(option) === shellSkillKey(item))?.name
          ?? (typeof name === 'string' && name || typeof skill_id === 'string' && skill_id || t('Skill'));
        const remove = () => {
          const next = skills.filter((_, i) => i !== index);
          onChange(setOption(value, 'skills', next.length ? next : undefined));
        };
        return <li key={index}><span>{label}</span>
          <Button variant="subtle" aria-label={t('Remove skill {{name}}', { name: label })} onClick={remove}>{t('Remove')}</Button>
        </li>;
      })}
    </ul>}
  </>;
}
