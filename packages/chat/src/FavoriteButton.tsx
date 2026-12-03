import * as Menu from '@radix-ui/react-dropdown-menu';
import { Tooltip } from '@streaik/themes';
import { useAppTranslation } from './i18n';

export type FavoriteItem = { key: string; name: string; detail?: string };

function FavoriteStar({ state }: { state: 'none' | 'some' | 'all' }) {
  return <svg className="chat-icon favorite-star" data-fill={state} viewBox="0 0 24 24" stroke="currentColor"
    strokeWidth="1.8" strokeLinejoin="round" fill="none" aria-hidden="true" focusable="false">
    <path d="m12 2 3.1 6.5 7.2 1-5.2 5.1 1.2 7.1-6.3-3.4-6.3 3.4 1.2-7.1-5.2-5.1 7.2-1Z" />
    {state === 'some' && <path fill="currentColor" stroke="none" d="M12 2v16.3l-6.3 3.4 1.2-7.1-5.2-5.1 7.2-1Z" />}
  </svg>;
}

export function FavoriteButton({ item, pressed, onToggle }: {
  item: FavoriteItem; pressed: boolean; onToggle: (key: string) => void;
}) {
  const { t } = useAppTranslation();
  return <Tooltip content={t(pressed ? 'Unfavorite {{name}}' : 'Favorite {{name}}', { name: item.name })} visualOnly>
    <button type="button" className="chat-row-button favorite-button" aria-label={t('Favorite {{name}}', { name: item.name })}
      aria-pressed={pressed} onClick={() => onToggle(item.key)}><FavoriteStar state={pressed ? 'all' : 'none'} /></button>
  </Tooltip>;
}

export function SelectionFavorites({ items, kind, favorites, onToggle, container }: {
  items: readonly FavoriteItem[]; kind: 'models' | 'agents'; favorites: ReadonlySet<string>;
  onToggle: (key: string) => void; container: HTMLElement | null;
}) {
  const { t } = useAppTranslation();
  const label = t(kind === 'models' ? 'Manage model favorites' : 'Manage agent favorites');
  if (!items.length) return <button type="button" className="chat-row-button favorite-button" aria-label={label} disabled>
    <FavoriteStar state="none" />
  </button>;
  if (items.length === 1) return <FavoriteButton item={items[0]} pressed={favorites.has(items[0].key)} onToggle={onToggle} />;

  const any = items.some(item => favorites.has(item.key));
  const all = any && items.every(item => favorites.has(item.key));
  const status = t(all ? 'All selected items are favorites' : any ? 'Some selected items are favorites' : 'No selected items are favorites');
  return <Menu.Root modal={false}>
    <Tooltip content={label} visualOnly><Menu.Trigger type="button" className="chat-row-button favorite-button"
      aria-label={label} aria-description={status}><FavoriteStar state={all ? 'all' : any ? 'some' : 'none'} /></Menu.Trigger></Tooltip>
    {container && <Menu.Portal container={container}>
      <Menu.Content className="chat-menu favorite-menu" aria-label={label} align="end" sideOffset={4} collisionPadding={8} hideWhenDetached>
        {items.map(item => <Menu.CheckboxItem key={item.key} className="chat-menu-item" checked={favorites.has(item.key)}
          textValue={item.name} onCheckedChange={() => onToggle(item.key)} onSelect={event => event.preventDefault()}>
          <FavoriteStar state={favorites.has(item.key) ? 'all' : 'none'} />
          <span>{item.name}{item.detail && items.some(other => other.key !== item.key && other.name === item.name) &&
            <small className="favorite-menu-detail">{item.detail}</small>}</span>
        </Menu.CheckboxItem>)}
      </Menu.Content>
    </Menu.Portal>}
  </Menu.Root>;
}
