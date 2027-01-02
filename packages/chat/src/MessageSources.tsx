import * as Menu from '@radix-ui/react-dropdown-menu';
import type { ChatMessage } from '@streaik/gateway';
import { Button, Tooltip } from '@streaik/themes';
import { useSyncExternalStore } from 'react';
import { CatalogMark } from './CatalogMark';
import { ChatIcon } from './ChatIcon';
import { publicWebUrl, websiteFavicon } from './favicons';
import { useAppTranslation } from './i18n';

const mobileQuery = '(max-width: 42rem)';
function observeViewport(update: () => void) {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}
const sourceLimit = () => window.matchMedia(mobileQuery).matches ? 3 : 5;
type Source = { href: string; title: string; origin: string; domain: string };

function SourceMark({ source }: { source: Source }) {
  const icon = websiteFavicon(source.origin);
  return <CatalogMark name={source.title} compact icons={icon ? [icon] : []} fallback={<ChatIcon name="link" />} />;
}

export function MessageSources({ message, container }: { message: ChatMessage; container: HTMLDivElement | null }) {
  if (message.role !== 'assistant') return null;
  const sources = new Map<string, Source>();
  for (const part of message.parts) {
    if (part.type !== 'source-url') continue;
    const url = publicWebUrl(part.url);
    if (!url) continue;
    const title = typeof part.title === 'string' ? part.title.trim() : '';
    const previous = sources.get(url.href);
    if (!previous || previous.title === url.hostname && title)
      sources.set(url.href, { href: url.href, title: title || url.hostname, origin: url.origin,
        domain: url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '') });
  }
  if (!sources.size) return null;
  return <SourceGroup sources={sources} container={container} />;
}

function SourceGroup({ sources, container }: { sources: Map<string, Source>; container: HTMLDivElement | null }) {
  const { t } = useAppTranslation();
  const visibleLimit = useSyncExternalStore(observeViewport, sourceLimit, () => 5);
  const visible = new Map<string, Source>();
  const overflow: Source[] = [];
  for (const source of sources.values()) {
    if (visible.size < visibleLimit && !visible.has(source.domain)) visible.set(source.domain, source);
    else overflow.push(source);
  }
  const label = `${t('Sources')} (${sources.size})`;
  return <div className="chat-sources" role="group" aria-label={t('Sources')}>
    {[...visible.values()].map(source => <Tooltip key={source.href} content={source.title} visualOnly>
      <a className="chat-source" href={source.href} target="_blank" rel="noopener noreferrer" aria-label={source.title}>
        <SourceMark source={source} />
      </a>
    </Tooltip>)}
    {overflow.length > 0 && <Menu.Root modal={false}>
      <Tooltip content={label} visualOnly><Menu.Trigger asChild>
        <Button className="chat-source-more" variant="subtle" type="button" aria-label={label}><ChatIcon name="more" /></Button>
      </Menu.Trigger></Tooltip>
      <Menu.Portal container={container}>
        <Menu.Content className="chat-menu chat-output-menu chat-source-menu" align="start" sideOffset={4} collisionPadding={8} hideWhenDetached>
          {overflow.map(source => <Menu.Item key={source.href} className="chat-menu-item" asChild textValue={source.title}>
            <a href={source.href} target="_blank" rel="noopener noreferrer" title={source.title}><SourceMark source={source} /><span>{source.title}</span></a>
          </Menu.Item>)}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>}
  </div>;
}
