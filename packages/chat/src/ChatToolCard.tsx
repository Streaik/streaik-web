import { Switch } from '@streaik/themes';
import { useId } from 'react';
import type { ReactNode } from 'react';

export function ChatToolCard({ title, toggle, children }: {
  title: string; children?: ReactNode;
  toggle?: { checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void };
}) {
  const id = useId();
  return <section className="chat-tool-card" aria-labelledby={id}>
    {toggle ? <header className="chat-tool-card-heading">
      <h3 id={id}>{title}</h3>
      <Switch label={title} hideLabel checked={toggle.checked} disabled={toggle.disabled} onCheckedChange={toggle.onChange} />
    </header> : <h3 id={id}>{title}</h3>}
    {children}
  </section>;
}
