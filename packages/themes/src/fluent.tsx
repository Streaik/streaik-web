import { Button } from '@fluentui/react-button';
import {
  Add24Regular, Apps24Regular, ArrowDownload24Regular, ArrowExit24Regular, ArrowExport24Regular, ArrowImport24Regular, ArrowLeft24Regular, ArrowRouting24Regular, ArrowSync24Regular, ArrowUp24Regular, ArrowUpload24Regular, Attach24Regular, BookOpen24Regular, Bot24Regular,
  Braces24Regular, BrainCircuit24Regular, BranchFork24Regular, Chat24Regular, Checkmark24Regular, ChevronDown24Regular, ChevronRight24Regular, Code24Regular, Color24Regular, Compose24Regular, Connector24Regular, Copy24Regular,
  Cube24Regular, DataBarVertical24Regular, Delete24Regular, Dismiss24Regular, Document24Regular, DocumentText24Regular, Edit24Regular, Globe24Regular, GridDots24Regular, ImageMultiple24Regular,
  Important24Regular, Info24Regular, Key24Regular, Link24Regular, LockClosed24Regular, LockOpen24Regular, Mic24Regular, MicOff24Regular, Money24Regular, MoreHorizontal24Regular, MoreVertical24Regular, PanelLeft24Regular, Person24Regular,
  Pause24Regular, Pin24Regular, PinOff24Regular, Play24Regular, PlugConnected24Regular, Pulse24Regular, Search24Regular, Settings24Regular, Shapes24Regular, Shield24Regular, ShieldCheckmark24Regular,
  PuzzlePiece24Regular, SignOut24Regular, Speaker224Regular, Stop24Regular, Tag24Regular, TextSortAscending24Regular, TextWordCount24Regular, Timer24Regular, Toolbox24Regular, TopSpeed24Regular, Video24Regular, WindowConsoleRegular,
  Cloud24Regular, Desktop24Regular, Eye24Regular, Options24Regular, RadioButton24Regular, Star24Regular,
} from '@fluentui/react-icons';
import { FluentProvider } from '@fluentui/react-provider';
import { Input } from '@fluentui/react-input';
import { Select } from '@fluentui/react-select';
import { Switch } from '@fluentui/react-switch';
import { Textarea } from '@fluentui/react-textarea';
import { teamsDarkTheme, teamsLightTheme, webDarkTheme, webLightTheme } from '@fluentui/react-theme';
import { Tooltip } from '@fluentui/react-tooltip';
import { lazy, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { choices } from './contract';
import type { ThemeAdapter, ThemeEnv } from './contract';
import { FluentTabs } from './FluentTabs';
import { nativeSelectOptions } from './selectOptions';

const parse = choices({ preset: ['web', 'teams'] });
const presetOptions = [{ value: 'web', label: 'Fluent Web' }, { value: 'teams', label: 'Microsoft Teams' }];

function tokens({ scheme, preferences }: ThemeEnv) {
  return preferences.preset === 'teams' ? (scheme === 'dark' ? teamsDarkTheme : teamsLightTheme) : (scheme === 'dark' ? webDarkTheme : webLightTheme);
}

// Scope Fluent's provider to its controls. The chat tree above the controls
// stays mounted when the selected adapter changes.
function Frame({ env, children, block }: { env: ThemeEnv; children: ReactNode; block?: boolean }) {
  return <FluentProvider theme={tokens(env)} applyStylesToPortals={false}
    style={{ display: block ? 'block' : 'inline-flex', minWidth: 0, maxWidth: '100%', background: 'transparent' }}>{children}</FluentProvider>;
}

const FluentSelect: ThemeAdapter['Select'] = ({ scheme, preferences, label, id, value, options, onValueChange, placeholder, disabled, className,
  required, 'aria-describedby': describedBy, 'aria-invalid': invalid }) =>
  <Frame env={{ scheme, preferences }}><Select id={id} aria-label={label} aria-describedby={describedBy} aria-invalid={invalid}
    select={{ className }} value={value} disabled={disabled} required={required}
    onChange={(_event, data) => onValueChange(data.value)}>
    {value === '' && <option value="" disabled>{placeholder}</option>}
    {nativeSelectOptions(options)}
  </Select></Frame>;

const tooltipPositions = { top: 'above', right: 'after', bottom: 'below', left: 'before' } as const;

const FluentTooltip: ThemeAdapter['Tooltip'] = ({ scheme, preferences, children, content, visualOnly, side = 'top', defaultOpen = false }) => {
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(defaultOpen);
  return <FluentProvider theme={tokens({ scheme, preferences })} ref={setFrame} style={{ display: 'contents' }}>
    <Tooltip content={{ children: content ?? '', style: { maxWidth: 'min(22rem, calc(100vw - 1rem))', overflowWrap: 'anywhere', zIndex: 40 } }}
      relationship={visualOnly || !content ? 'inaccessible' : 'description'}
      visible={!!content && open} onVisibleChange={(_event, { visible }) => setOpen(!!content && visible)}
      mountNode={frame?.closest('dialog') ? frame : undefined} positioning={{ position: tooltipPositions[side], strategy: 'fixed' }}>
      {children}
    </Tooltip>
  </FluentProvider>;
};

const FluentPlot = lazy(() => import('./charts/FluentChart'));
const FluentChart: ThemeAdapter['Chart'] = (props) => <Frame env={props} block><FluentPlot {...props} /></Frame>;
const FluentTable = lazy(() => import('./csv/FluentCsvTable'));
const FluentCsvTable: ThemeAdapter['CsvTable'] = (props) => <Frame env={props} block><FluentTable {...props} /></Frame>;

export const fluent: ThemeAdapter = {
  Chart: FluentChart,
  CsvTable: FluentCsvTable,
  parse,
  Tooltip: FluentTooltip,
  TabList: ({ className, scheme, preferences, ...props }) => <FluentProvider className={className} data-themed-tabs="fluent"
    theme={tokens({ scheme, preferences })} style={{ minWidth: 0, background: 'transparent' }}>
    <FluentTabs {...props} />
  </FluentProvider>,
  icons: {
    back: ArrowLeft24Regular,
    close: Dismiss24Regular,
    website: Globe24Regular,
    docs: BookOpen24Regular,
    structure: Braces24Regular,
    pricing: Money24Regular,
    terms: Document24Regular,
    privacy: Shield24Regular,
    console: WindowConsoleRegular,
    models: Cube24Regular,
    images: ImageMultiple24Regular,
    videos: Video24Regular,
    providers: PlugConnected24Regular,
    usage: DataBarVertical24Regular,
    mcp: Connector24Regular,
    route: ArrowRouting24Regular,
    agents: Bot24Regular,
    plugins: PuzzlePiece24Regular,
    local: Desktop24Regular,
    hosted: Cloud24Regular,
    choice: RadioButton24Regular,
    configuration: Options24Regular,
    favorite: Star24Regular,
    sidebar: PanelLeft24Regular,
    compose: Compose24Regular,
    add: Add24Regular,
    attachment: Attach24Regular,
    input: ArrowImport24Regular,
    output: ArrowExit24Regular,
    mic: Mic24Regular,
    micOff: MicOff24Regular,
    link: Link24Regular,
    edit: Edit24Regular,
    user: Person24Regular,
    settings: Settings24Regular,
    info: Info24Regular,
    attention: Important24Regular,
    brain: BrainCircuit24Regular,
    tool: Toolbox24Regular,
    palette: Color24Regular,
    key: Key24Regular,
    lock: LockClosed24Regular,
    lockOpen: LockOpen24Regular,
    logout: SignOut24Regular,
    more: MoreHorizontal24Regular,
    moreVertical: MoreVertical24Regular,
    pin: Pin24Regular,
    unpin: PinOff24Regular,
    trash: Delete24Regular,
    copy: Copy24Regular,
    download: ArrowDownload24Regular,
    upload: ArrowUpload24Regular,
    preview: Eye24Regular,
    refresh: ArrowSync24Regular,
    tag: Tag24Regular,
    check: Checkmark24Regular,
    tokens: Code24Regular,
    cost: Money24Regular,
    timer: Timer24Regular,
    speed: TopSpeed24Regular,
    play: Play24Regular,
    pause: Pause24Regular,
    stop: Stop24Regular,
    send: ArrowUp24Regular,
    search: Search24Regular,
    chevronDown: ChevronDown24Regular,
    chevronRight: ChevronRight24Regular,
    grid: Apps24Regular,
    language: Chat24Regular,
    decision: BranchFork24Regular,
    ranking: TextSortAscending24Regular,
    realtime: Pulse24Regular,
    transcription: DocumentText24Regular,
    embedding: GridDots24Regular,
    audio: Speaker224Regular,
    moderation: ShieldCheckmark24Regular,
    shapes: Shapes24Regular,
    contextWindow: TextWordCount24Regular,
    outputLimit: ArrowExport24Regular,
  },
  style: (env) => {
    const t = tokens(env);
    return {
      '--background': t.colorNeutralBackground1, '--foreground': t.colorNeutralForeground1,
      '--surface': t.colorNeutralBackground1, '--muted': t.colorNeutralForeground3,
      '--soft': t.colorNeutralBackground3, '--border': t.colorNeutralStroke2,
      '--action': t.colorBrandBackground, '--on-action': t.colorNeutralForegroundOnBrand,
      '--focus': t.colorBrandForeground1, '--danger': t.colorPaletteRedForeground1,
      '--radius': t.borderRadiusMedium, fontFamily: t.fontFamilyBase,
    } as CSSProperties;
  },
  Button: ({ scheme, preferences, variant, ...props }) => <Frame env={{ scheme, preferences }}>
    <Button {...props} appearance={variant === 'subtle' ? 'subtle' : variant ?? 'secondary'} />
  </Frame>,
  Switch: ({ scheme, preferences, onCheckedChange, ...props }) => <Frame env={{ scheme, preferences }}>
    <Switch {...props} onChange={(_event, data) => onCheckedChange?.(data.checked)} />
  </Frame>,
  Select: FluentSelect,
  Input: ({ scheme, preferences, className, style, ...props }) => <Frame env={{ scheme, preferences }} block>
    <Input {...props} style={{ width: '100%', ...style }} input={{ className }} />
  </Frame>,
  Textarea: ({ scheme, preferences, className, style, ...props }) => <Frame env={{ scheme, preferences }} block>
    <Textarea {...props} style={{ width: '100%', ...style }} textarea={{ className }} resize="vertical" />
  </Frame>,
  Settings: ({ scheme, preferences, onChange, translate }) => <div className="appearance-row">
    <label htmlFor="fluent-preset">{translate('Fluent preset')}</label>
    <FluentSelect scheme={scheme} preferences={preferences} id="fluent-preset" label={translate('Fluent preset')}
      value={preferences.preset} options={presetOptions} onValueChange={(preset) => onChange({ preset })} />
  </div>,
};
