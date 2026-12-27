import { Suspense, createContext, lazy, useContext, useEffect, useId, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { ButtonProps, ColorMode, DateTimeInputProps, IconName, InputProps, JsonViewerProps, MultiSelectProps, Preferences, SelectProps, SwitchProps, TabListProps, TextareaProps, ThemeAdapter, ThemeEnv, TooltipProps } from './contract';
import { AudioPlayerView } from './AudioPlayer';
import type { AudioPlayerProps } from './AudioPlayer';
import { ChartFigure } from './charts/ChartFigure';
import type { ChartProps } from './charts/ChartFigure';
import type { CsvViewerProps } from './csv/types';
import { DropdownSelect } from './DropdownSelect';
import { FallbackJsonViewer } from './FallbackJsonViewer';
import { html } from './html';
import { SearchableSelect } from './SearchableSelect';
import './theme.css';

const registry = {
  shadcn: { label: 'shadcn', load: () => import('./shadcn.tsx').then((m) => m.shadcn) },
  html: { label: 'HTML', load: async () => html },
  fluent: { label: 'Fluent', load: () => import('./fluent.tsx').then((m) => m.fluent) },
  material: { label: 'Material UI', load: () => import('./material.tsx').then((m) => m.material) },
  bootstrap: { label: 'Bootstrap', load: () => import('./bootstrap.tsx').then((m) => m.bootstrap) },
  antdesign: { label: 'Ant Design', load: () => import('./antdesign.tsx').then((m) => m.antdesign) },
};
export type ThemeId = keyof typeof registry;
export type { ColorMode, IconName };
export type { AudioPlayerProps } from './AudioPlayer';
export type { ChartSpec } from './charts/spec';
export type { ChartProps } from './charts/ChartFigure';
export type { CsvViewerProps } from './csv/types';
export type { MultiSelectProps, SelectGroup, SelectOption, SelectProps, SelectSearch, SwitchProps } from './contract';
export { DropdownSelect };
const themes = Object.keys(registry) as ThemeId[];
const fallback: ThemeEnv = { scheme: 'light', preferences: html.parse(undefined) };
const darkQuery = '(prefers-color-scheme: dark)';
const themeKey = 'streaik.theme';
const modeKey = 'streaik.color-mode';
const optionsKey = (theme: ThemeId) => `streaik.theme-settings.v1.${theme}`;

function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function write(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); }
  catch { /* Appearance still works without browser storage. */ }
}

function readOptions(theme: ThemeId): unknown {
  const value = read(optionsKey(theme));
  if (!value || value.length > 4096) return undefined;
  try { return JSON.parse(value); } catch { return undefined; }
}

function getTheme(): ThemeId {
  const value = read(themeKey);
  return themes.find((id) => id === value) ?? 'shadcn';
}

function getMode(): ColorMode {
  const value = read(modeKey);
  return value === 'dark' || value === 'light' ? value : 'system';
}

function subscribe(listener: () => void) {
  const query = window.matchMedia(darkQuery);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}

type AppearanceState = {
  adapter: ThemeAdapter;
  env: ThemeEnv;
  theme: ThemeId;
  mode: ColorMode;
  phase: 'loading' | 'ready' | 'error';
  chooseTheme: (theme: ThemeId) => void;
  chooseMode: (mode: ColorMode) => void;
  changeOptions: (options?: Preferences) => void;
};

const Appearance = createContext<AppearanceState | null>(null);

export function useColorScheme() {
  return useContext(Appearance)?.env.scheme ?? fallback.scheme;
}

export function useThemeName() {
  const active = useContext(Appearance);
  return active ? registry[active.theme].label : undefined;
}

export function JsonViewer(props: JsonViewerProps) {
  const active = useContext(Appearance);
  const Viewer = active?.adapter.JsonViewer;
  const env = active?.env ?? fallback;
  const generic = <FallbackJsonViewer {...props} scheme={env.scheme} />;
  return Viewer ? <Suspense fallback={generic}><Viewer {...props} {...env} /></Suspense> : generic;
}

export function Chart(props: ChartProps) {
  const active = useContext(Appearance);
  const Plot = active?.phase === 'loading' ? undefined : (active?.adapter ?? html).Chart;
  return <ChartFigure key={active?.phase === 'ready' ? active.theme : active?.phase ?? 'html'} {...props} renderer={Plot} env={active?.env ?? fallback} />;
}

export function AudioPlayer(props: AudioPlayerProps) {
  const appearance = useContext(Appearance);
  // The media element stays mounted when the surrounding controls switch adapters.
  return <AudioPlayerView {...props} ui={{ Button, Icon, Select }} themed={!appearance || appearance.phase === 'ready'} />;
}

const CsvPreview = lazy(() => import('./csv/CsvViewer'));

/** Preview a CSV string or file independently of chat or any tool protocol. */
export function CsvViewer(props: CsvViewerProps) {
  const active = useContext(Appearance);
  const adapter = active?.adapter ?? html;
  return <Suspense fallback={<p role="status">{props.translate?.('Loading CSV…') ?? 'Loading CSV…'}</p>}>
    <CsvPreview {...props} renderer={adapter.CsvTable} env={active?.env ?? fallback} />
  </Suspense>;
}

export function ThemeRoot({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState(getTheme);
  const [mode, setMode] = useState(getMode);
  const [modules, setModules] = useState<Partial<Record<ThemeId, ThemeAdapter | 'error'>>>({ html });
  const [options, setOptions] = useState<Partial<Record<ThemeId, unknown>>>(() => Object.fromEntries(themes.map((id) => [id, readOptions(id)])));
  const systemDark = useSyncExternalStore(subscribe, () => window.matchMedia(darkQuery).matches, () => false);
  const scheme = mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;
  const active = modules[theme];
  useEffect(() => {
    if (active) return;
    let pending = true;
    void registry[theme].load().then(
      (adapter) => { if (pending) setModules((previous) => ({ ...previous, [theme]: adapter })); },
      () => { if (pending) setModules((previous) => ({ ...previous, [theme]: 'error' })); },
    );
    return () => { pending = false; };
  }, [theme, active]);
  const adapter = active && active !== 'error' ? active : html;
  const preferences = adapter.parse(options[theme]);
  const env = { scheme, preferences };
  const chooseTheme = (id: ThemeId) => { setTheme(id); write(themeKey, id); };
  const chooseMode = (next: ColorMode) => { setMode(next); write(modeKey, next); };
  const changeOptions = (next?: Preferences) => {
    if (!active || active === 'error') return;
    const parsed = active.parse(next);
    setOptions((previous) => ({ ...previous, [theme]: parsed }));
    write(optionsKey(theme), next ? JSON.stringify(parsed) : null);
  };
  return <Appearance.Provider value={{ adapter, env, theme, mode, phase: active === 'error' ? 'error' : active ? 'ready' : 'loading', chooseTheme, chooseMode, changeOptions }}>
    <div className="streaik-theme" data-theme={theme} data-scheme={scheme}
      data-bs-theme={theme === 'bootstrap' && active === adapter ? scheme : undefined} style={adapter.style?.(env)}>
      {children}
    </div>
  </Appearance.Provider>;
}

export function Button({ className = '', type = 'button', title, ...props }: ButtonProps) {
  const active = useContext(Appearance);
  const Control = active?.adapter.Button ?? html.Button;
  const button = <Control {...props} {...(active?.env ?? fallback)} type={type} className={`ui-button ${className}`} />;
  return title ? <Tooltip content={title}>{button}</Tooltip> : button;
}

export function Switch({ label, hideLabel, className, title, disabled, onCheckedChange, ...props }: SwitchProps) {
  const id = useId();
  const active = useContext(Appearance);
  const Control = (active?.adapter ?? html).Switch;
  return <div className={className ? `ui-switch ${className}` : 'ui-switch'} title={title}>
    <Control {...props} {...(active?.env ?? fallback)} id={id} aria-label={hideLabel ? label : undefined}
      disabled={disabled || !onCheckedChange} onCheckedChange={onCheckedChange} />
    {!hideLabel && <label htmlFor={id}>{label}</label>}
  </div>;
}

export function Tooltip(props: TooltipProps) {
  const active = useContext(Appearance);
  const Hint = active?.adapter.Tooltip ?? html.Tooltip;
  return <Hint {...props} {...(active?.env ?? fallback)} />;
}

export function TabList<T extends string>({ items, onValueChange, vertical, fallback: fallbackList, ...props }: TabListProps<T> &
  ({ vertical?: false; fallback?: never } | { vertical: true; fallback: ReactNode })) {
  const active = useContext(Appearance);
  const adapter = active?.adapter ?? html;
  const List = vertical ? adapter.VerticalTabList : adapter.TabList;
  if (!List) return fallbackList;
  return <List {...props} {...(active?.env ?? fallback)} items={items} onValueChange={value => {
    const item = items.find(item => item.value === value);
    if (item && !item.disabled) onValueChange(item.value);
  }} />;
}

// Icons decorate their parent control or badge, which owns the accessible label.
export function Icon({ name, className, size = 18 }: { name: IconName; className?: string; size?: number }) {
  const adapter = useContext(Appearance)?.adapter ?? html;
  const Glyph = adapter.icons[name];
  return <Glyph className={className} width={size} height={size} aria-hidden="true" focusable="false" />;
}

export function Select(props: SelectProps | MultiSelectProps) {
  const active = useContext(Appearance);
  const adapter = active?.adapter ?? html;
  const className = `ui-select ${props.className ?? ''}`;
  if (props.multiple || props.search) {
    return <SearchableSelect {...props} search={props.search === false ? false : typeof props.search === 'object' ? props.search : {}}
      icons={adapter.icons} Tooltip={Tooltip} className={className} />;
  }
  const Control = adapter.Select;
  return <Control {...props} {...(active?.env ?? fallback)} className={className} />;
}

export function Input({ className = '', ...props }: InputProps) {
  const active = useContext(Appearance);
  const Control = active?.adapter.Input ?? html.Input;
  return <Control {...props} {...(active?.env ?? fallback)} className={`ui-input ${className}`} />;
}

export function DateTimeInput({ onValueChange, ...props }: DateTimeInputProps) {
  const active = useContext(Appearance);
  const Picker = active?.adapter.DateTimeInput;
  const native = <Input {...props} type="datetime-local" step="any"
    onChange={({ currentTarget: input }) => onValueChange(input.validity.badInput ? null : input.value)}
    onInput={({ currentTarget: input }) => { if (input.validity.badInput) onValueChange(null); }}
    onBlur={({ currentTarget: input }) => { if (!input.value) onValueChange(input.validity.badInput ? null : ''); }} />;
  return Picker ? <Suspense fallback={native}>
    <Picker {...props} {...(active?.env ?? fallback)} onValueChange={onValueChange} />
  </Suspense> : native;
}

export function Textarea({ className = '', ...props }: TextareaProps) {
  const active = useContext(Appearance);
  const Control = active?.adapter.Textarea ?? html.Textarea;
  return <Control {...props} {...(active?.env ?? fallback)} className={`ui-textarea ${className}`} />;
}

export function ColorModeSettings({ translate = (key: string) => key }: { translate?: (key: string) => string } = {}) {
  const active = useContext(Appearance);
  const id = useId();
  if (!active) return null;
  const label = translate('Color mode');
  return <div className="appearance-row"><label htmlFor={id}>{label}</label>
    <DropdownSelect id={id} label={label} value={active.mode} options={[
      { value: 'system', label: translate('System') }, { value: 'light', label: translate('Light') }, { value: 'dark', label: translate('Dark') },
    ]} onValueChange={next => {
      if (next === 'light' || next === 'dark' || next === 'system') active.chooseMode(next);
    }} />
  </div>;
}

export function ThemeSettings({ translate = (key: string) => key, themeText }: {
  translate?: (key: string) => string;
  themeText?: (theme: string, action: 'settings' | 'reset') => string;
} = {}) {
  const active = useContext(Appearance);
  const id = useId();
  if (!active) return null;
  const { theme, env, phase, adapter, chooseTheme, changeOptions } = active;
  const Settings = adapter.Settings;
  const label = translate('Theme');
  return <>
    <div className="appearance-row"><label htmlFor={id}>{label}</label>
      <DropdownSelect id={id} label={label} value={theme} options={themes.map(value => ({ value, label: registry[value].label }))}
        onValueChange={value => {
          const next = themes.find(theme => theme === value);
          if (next) chooseTheme(next);
        }} />
    </div>
    {phase === 'ready' ? Settings && <fieldset className="appearance-fields">
      <legend>{themeText?.(registry[theme].label, 'settings') ?? `${registry[theme].label} settings`}</legend>
      <Settings key={theme} {...env} onChange={changeOptions} translate={translate} />
      <div><Button onClick={() => changeOptions()}>{themeText?.(registry[theme].label, 'reset') ?? `Reset ${registry[theme].label} settings`}</Button></div>
    </fieldset> : <p role={phase === 'error' ? 'alert' : 'status'}>{translate(phase === 'error' ? 'Could not load this theme. Choose another theme or reload the page.' : 'Loading theme settings…')}</p>}
  </>;
}
