import { Button, Switch } from '@streaik/themes';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CatalogMark } from './CatalogMark';
import { ChatIcon } from './ChatIcon';
import { DialogTabs } from './DialogTabs';
import { FavoriteButton } from './FavoriteButton';
import { favoriteProviderSkillIds, skillFavoriteKey } from './favorites';
import { useAppTranslation } from './i18n';
import { useProviderFilters } from './ProviderFilters';
import { isRemoteSkillOff, visibleProviderChoices } from './providerSelection';
import { defaultSkillVersion } from './skillBundles';
import type { LocalSkill } from './skillBundles';
import { SkillDialog } from './SkillDialogs';
import type { LocalSkills } from './useLocalSkills';
import type { RemoteSkills } from './useRemoteSkills';

type SkillChoice = { id: string; name: string; description: string; enabled: boolean; provider?: string;
  favoriteKey?: string; change?: (enabled: boolean) => void; unavailable?: boolean };

function SkillMark({ name, provider, compact }: { name: string; provider?: string; compact?: boolean }) {
  return <CatalogMark name={name} provider={provider} compact={compact} fallback={<ChatIcon name="docs" />} />;
}

export function useChatSkillChoices({ active, open, gateway, scope, local, remote, selected, favorites, onSelected, plugins }: {
  active: boolean; open: boolean; gateway: boolean; scope: string; local: LocalSkills; remote: RemoteSkills;
  selected: readonly string[]; favorites: ReadonlySet<string>; onSelected: (ids: string[]) => void;
  plugins: readonly { skill: LocalSkill; pluginName: string; remove: () => void }[];
}) {
  const { enabled } = useProviderFilters();
  const canBrowseRemote = active && gateway && remote.online;
  const { cursor, busy, needsLoad, error, load, skills } = remote;
  const visible = useMemo(() => canBrowseRemote ? visibleProviderChoices(skills, selected, ({ id }) => isRemoteSkillOff(enabled, id)) : [],
    [canBrowseRemote, skills, selected, enabled]);
  const remoteFavorites = useMemo(() => favoriteProviderSkillIds(favorites, scope), [favorites, scope]);
  // Resolve favorite labels through the same paged catalog used by the picker and replay.
  const awaitingFavorites = canBrowseRemote && remoteFavorites.some(id => !selected.includes(id) && !isRemoteSkillOff(enabled, id)
    && !visible.some(skill => skill.id === id));
  const loadingRemote = canBrowseRemote && error === undefined && (busy || needsLoad || !!cursor);
  useEffect(() => {
    if ((open || awaitingFavorites) && loadingRemote && !busy) load(cursor);
  }, [open, awaitingFavorites, loadingRemote, busy, load, cursor]);

  const setRemote = (id: string, enabled: boolean) => onSelected(enabled ? [...new Set([...selected, id])] : selected.filter(item => item !== id));
  const rows: SkillChoice[] = active ? [
    ...(local.ready ? local.skills.filter(skill => open || favorites.has(skillFavoriteKey(skill.id))).map(skill => {
      const { name, description } = defaultSkillVersion(skill).metadata;
      return { id: `local:${skill.id}`, name, description, enabled: skill.enabled, favoriteKey: skillFavoriteKey(skill.id),
        change: gateway ? (enabled: boolean) => local.update(items => items.map(item => item.id === skill.id ? { ...item, enabled } : item)) : undefined };
    }) : []),
    ...visible.filter(skill => open || favorites.has(skillFavoriteKey(skill.id, scope))).map(skill => ({
      id: skill.id, name: skill.name, description: skill.description, provider: skill.id.split('/')[0], enabled: selected.includes(skill.id),
      favoriteKey: skillFavoriteKey(skill.id, scope), change: (enabled: boolean) => setRemote(skill.id, enabled),
    })),
    ...(open ? plugins.map(({ skill, pluginName, remove }) => {
      const { name, description } = defaultSkillVersion(skill).metadata;
      return { id: skill.id, name: `${pluginName} · ${name}`, description, enabled: true,
        change: (enabled: boolean) => { if (!enabled) remove(); } };
    }) : []),
    ...(open && gateway && !loadingRemote ? selected.filter(id => !visible.some(skill => skill.id === id)).map(id => ({
      id, name: id, description: '', enabled: true, favoriteKey: skillFavoriteKey(id, scope), unavailable: true,
      change: (enabled: boolean) => { if (!enabled) setRemote(id, false); },
    })) : []),
  ] : [];
  const shortcuts = rows.filter(row => row.favoriteKey && favorites.has(row.favoriteKey) && !row.enabled && row.change)
    .sort((a, b) => a.name.localeCompare(b.name)).map(row => ({ id: row.id, title: row.name,
      artwork: <SkillMark name={row.name} provider={row.provider} compact />, enable: () => row.change?.(true) }));
  return { rows, shortcuts, loadingRemote, remoteError: canBrowseRemote ? error : undefined, retry: () => load(cursor) };
}

export function ChatSkillsPicker({ close, rows, locked, local, loadingRemote, remoteError, retry, favorites, onFavorite }: {
  close: () => void; rows: readonly SkillChoice[]; locked: boolean; local: LocalSkills; loadingRemote: boolean;
  remoteError?: string; retry: () => void; favorites: ReadonlySet<string>; onFavorite: (key: string) => void;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'all' | 'favorites'>('all');
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const results = rows.filter(row => {
    if (tab === 'favorites' && (!row.favoriteKey || !favorites.has(row.favoriteKey))) return false;
    const text = `${row.name}\n${row.description}\n${row.id}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
  return <SkillDialog title={t('Skills')} onClose={close} className="chat-skill-picker">
    <div className="catalog-filters"><input ref={search} type="search" aria-label={t('Search skills')} placeholder={t('Search...')}
      value={query} onChange={event => setQuery(event.currentTarget.value)} /></div>
    <DialogTabs id={id} label={t('Skill sources')} tabs={[[ 'all', t('All') ], [ 'favorites', t('Favorites') ]]} value={tab} onChange={setTab} />
    <div id={`${id}-${tab}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}-tab`}>
      {!local.ready && <p role="status">{t('Loading local skills…')}</p>}
      {local.notice && <p role="status">{t(local.notice)}</p>}
      {loadingRemote && <p role="status">{t('Loading provider skills…')}</p>}
      {remoteError !== undefined && <div><p role="alert">{t(remoteError || 'Could not load provider skills.')}</p>
        <Button type="button" onClick={retry}>{t('Retry')}</Button></div>}
      {results.length > 0 ? <div className="chat-skill-choices">
        {results.map(row => <article className="catalog-card chat-skill-choice" key={row.id} aria-label={row.name}>
          <div className="chat-skill-choice-header">
            <div className="catalog-card-title"><SkillMark name={row.name} provider={row.provider} /><h3>{row.name}</h3></div>
            <div className="chat-skill-choice-actions">
              {row.favoriteKey && <FavoriteButton item={{ key: row.favoriteKey, name: row.name }} pressed={favorites.has(row.favoriteKey)}
                onToggle={key => { if (tab === 'favorites') search.current?.focus(); onFavorite(key); }} />}
              <Switch label={row.name} checked={row.enabled} disabled={locked || !row.change} onCheckedChange={enabled => row.change?.(enabled)} hideLabel />
            </div>
          </div>
          {row.unavailable ? <p>{t('This skill is not available in the current gateway catalog.')}</p> : row.description && <p>{row.description}</p>}
        </article>)}
      </div> : local.ready && !loadingRemote && remoteError === undefined && <p role="status">
        {t(words.length ? 'No matching skills.' : tab === 'favorites' ? 'No favorite skills yet.' : 'No skills found.')}</p>}
    </div>
  </SkillDialog>;
}
