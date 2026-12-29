import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, Select, Textarea, Tooltip } from '@streaik/themes';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ChatIcon } from './ChatIcon';
import { chatAttachmentIssue, chatAttachmentTotalMb, exceedsChatAttachmentTotal } from './chatAttachmentPolicy';
import type { ChatAttachmentIssue, ChatAttachmentPreferences } from './chatAttachmentPolicy';
import { attachmentByteLimit, attachmentCountLimit, composeAttachmentParts, fileMediaType, httpLink, isTextAttachment, linkMediaType } from './chatAttachments';
import type { AttachmentPart, DraftAttachment } from './chatAttachments';
import { canExtractFileText } from './fileText';
import { reasoningLevels } from './chatPreferences';
import type { ReasoningLevel } from './chatPreferences';
import { appendDictation } from './composerDictation';
import type { ComposerDictation } from './composerDictation';
import { ComposerAttachmentMenu } from './ComposerAttachmentMenu';
import { ComposerUsage } from './ComposerUsage';
import { useAppTranslation } from './i18n';
import { hasMcpPickerResources, McpComposerPicker, useMcpComposerCatalog } from './McpComposerPicker';
import type { ConnectedMcpServer } from './mcpChatContext';
import type { McpOutput, McpServer } from './mcp';
import type { McpServerRecord } from './mcpConfiguration';
import { useComposerDictation } from './useComposerDictation';
import { importSpeechText, isSpeechTextFile, mergeSpeechText, speechFileAccept } from './speechFiles';
import { useFileLibrary, useLibraryFiles } from './FileLibraryProvider';
import { FilePicker, isSelectableLibraryFile } from './FilePicker';
import { isRemoteFile } from './fileLibrary';
import type { LibraryFile, PickedFile } from './fileLibrary';
import { isVideoInputMedia, videoAttachmentAccept } from './videoDraft';
import type { VideoDraft } from './videoDraft';

export function AttachmentChip({ name, url, note, icon, artwork, children }: { name: string; url?: URL; note?: string; icon?: Parameters<typeof ChatIcon>[0]['name']; artwork?: ReactNode; children?: ReactNode }) {
  return <Tooltip content={url?.href ?? name} visualOnly><span className="chat-attachment">
    {artwork ?? <ChatIcon name={icon ?? (url ? 'link' : 'attachment')} />}
    {url ? <a href={url.href} target="_blank" rel="noopener noreferrer">{name}</a> : <span className="chat-attachment-name">{name}</span>}
    {note && <small>{note}</small>}{children}
  </span></Tooltip>;
}

type ImageDraft = { prompt: string; attachments: DraftAttachment[] };
export type ComposerBadge = { key: string; label: string; removeName?: string; icon: 'mcp' | 'tool' | 'docs' | 'plugins'; artwork?: ReactNode; disabled?: boolean; remove: () => void };
type DraftMcpResource = { record: McpServerRecord; uri: string; label: string; parts: AttachmentPart[]; size: number };
type ComposerShortcuts = { disabled: boolean; available: readonly { id: string; title: string; artwork?: ReactNode; enable: () => void }[] };
type ComposerContextChoices = ComposerShortcuts & { open: () => void };
type ComposerMcp = ComposerContextChoices & { servers: readonly ConnectedMcpServer[];
  connect: (record: McpServerRecord) => McpServer | undefined; formElicitation: (record: McpServerRecord) => boolean };
type ComposerProps = { busy: boolean; canSend: boolean; dictation?: ComposerDictation; scheduling?: boolean } & (
  { image?: undefined; video?: undefined; speech?: undefined; convert: boolean; onSend: (parts: AttachmentPart[]) => void; onChatSettings: () => void; onViewContext: () => void; linkedDraft?: string;
    attachmentPreferences: ChatAttachmentPreferences; mcp?: ComposerMcp; skills?: ComposerContextChoices;
    plugins?: ComposerShortcuts; badges?: readonly ComposerBadge[]; usage?: Parameters<typeof ComposerUsage>[0];
    onStop: () => void; menuContainer: HTMLDivElement | null; active?: boolean; canSendWhileBusy?: boolean;
    voice?: { phase?: 'connecting' | 'active' | 'closing'; start: () => void; stop: () => void; manualTurn?: () => void;
      emptyOnly?: boolean; preview?: string; sendText?: (text: string) => void; mute?: () => void; muted?: boolean; interrupt?: () => void;
      video?: (frame: HTMLVideoElement) => Promise<void>; attachVideo?: (track: MediaStreamTrack | null) => Promise<void>; microphoneAvailable?: boolean };
    world?: { phase?: 'connecting' | 'active' | 'closing'; ready: boolean; submit: (text: string) => string | undefined; stop: () => void };
    reasoning?: { value: ReasoningLevel; onChange: (value: ReasoningLevel) => void } } |
  { image: { draft: ImageDraft; onChange: (value: ImageDraft) => void; onSend: () => void; onSettings: () => void }; video?: undefined; speech?: undefined; onStop: () => void; menuContainer: HTMLDivElement | null } |
  { image?: undefined; video: { draft: VideoDraft; onChange: (value: VideoDraft) => void; onSend: () => void; onSettings: () => void }; speech?: undefined; onStop?: undefined; menuContainer: HTMLDivElement | null } |
  { image?: undefined; video?: undefined; speech: { text: string; onChange: (text: string) => void; onSend: () => void; onSettings: () => void }; onStop: () => void; menuContainer: HTMLDivElement | null }
);

const chatPolicyFor = (props: ComposerProps) => props.image || props.video || props.speech ? undefined : props.attachmentPreferences;
class InvalidChatAttachments extends Error {}

function ComposerContextMenu({ label, icon, choices, openPicker, disabled, deferDialog, container, leading, onOpenChange }: {
  label: string; icon?: 'mcp' | 'docs' | 'plugins'; choices: ComposerShortcuts; openPicker?: () => void; disabled: boolean;
  leading?: ReactNode;
  onOpenChange?: (open: boolean) => void;
  deferDialog: (open: () => void) => void; container: HTMLDivElement | null;
}) {
  const { t } = useAppTranslation();
  const open = openPicker && (() => deferDialog(openPicker));
  const mark = icon && <ChatIcon name={icon} />;
  if (!leading && !choices.available.length) return open ? <Menu.Item className="chat-menu-item" aria-haspopup="dialog"
    disabled={disabled || choices.disabled} onSelect={open}>{mark}{label}</Menu.Item> : null;
  return <Menu.Sub onOpenChange={onOpenChange}>
    <Menu.SubTrigger className="chat-menu-item" disabled={disabled || choices.disabled}>{mark}{label}
      <span className="chat-menu-arrow" aria-hidden="true">›</span>
    </Menu.SubTrigger>
    <Menu.Portal container={container}>
      <Menu.SubContent className="chat-menu chat-model-context-menu" sideOffset={4} collisionPadding={8} hideWhenDetached>
        {leading}
        {leading && (choices.available.length > 0 || open) && <Menu.Separator className="chat-menu-separator" />}
        {choices.available.map(({ id, title, artwork, enable }) => <Menu.Item key={id} className="chat-menu-item"
          textValue={title} onSelect={enable}>{artwork}{title}</Menu.Item>)}
        {open && <Menu.Item className="chat-menu-item" aria-haspopup="dialog" onSelect={open}><ChatIcon name="more" />{t('More…')}</Menu.Item>}
      </Menu.SubContent>
    </Menu.Portal>
  </Menu.Sub>;
}

export function ChatComposer(props: ComposerProps) {
  const { busy, canSend, onStop, image, video, speech } = props;
  const visual = image ?? video;
  const media = !!(visual || speech);
  const convert = !image && !video && !speech && props.convert;
  const { t } = useAppTranslation();
  const chatPolicy = chatPolicyFor(props);
  const world = !image && !video && !speech ? props.world : undefined;
  const allowFileUploads = !world && (chatPolicy?.uploadsEnabled ?? true);
  const reasoning = !image && !video && !speech ? props.reasoning : undefined;
  const library = useFileLibrary();
  const active = image || video || speech ? true : props.active !== false;
  const browseFiles = !!library?.scope && active && allowFileUploads;
  const libraryFiles = useLibraryFiles(browseFiles ? library : undefined);
  const acceptsFile = (file: LibraryFile) => image ? file.mediaType.startsWith('image/')
    : video ? isVideoInputMedia(file.mediaType) : !speech || !isRemoteFile(file) && isSpeechTextFile(file.name, file.mediaType);
  const canSearchFiles = libraryFiles.some(file => isSelectableLibraryFile(file) && acceptsFile(file));
  const [filePicker, setFilePicker] = useState(false);
  if (filePicker && !browseFiles) setFilePicker(false);
  const mcp = !image && !video && !speech ? props.mcp : undefined;
  const skills = !image && !video && !speech ? props.skills : undefined;
  const plugins = !image && !video && !speech ? props.plugins : undefined;
  const badges = !image && !video && !speech ? props.badges : undefined;
  const usage = !image && !video && !speech ? props.usage : undefined;
  const hasUsage = usage && (!!usage.context || usage.cost !== undefined || !!usage.schedule);
  const voice = !image && !video && !speech ? props.voice : undefined;
  const [camera, setCamera] = useState(false);
  const frame = voice?.phase === 'active' && active ? voice.video : undefined;
  const attachVideo = voice?.phase === 'active' && active ? voice.attachVideo : undefined;
  useEffect(() => { setCamera(false); }, [frame, attachVideo]);
  const voiceLabel = t(voice?.phase === 'connecting' ? 'Cancel voice session' : voice?.phase ? 'Stop voice session' : 'Start voice session');
  const micLabel = t(voice?.muted ? 'Unmute microphone' : 'Mute microphone');
  const cameraLabel = t(camera ? 'Disable camera' : 'Enable camera');
  const plusLabel = t(speech ? 'Import text files' : mcp ? 'Add to message' : 'Add attachments');
  const id = useId();
  const linkedDraft = !image && !video && !speech ? props.linkedDraft : undefined;
  const [receivedDraft, setReceivedDraft] = useState(linkedDraft);
  const [localDraft, setLocalDraft] = useState(linkedDraft ?? '');
  if (receivedDraft !== linkedDraft) {
    setReceivedDraft(linkedDraft);
    if (linkedDraft && !localDraft.trim()) setLocalDraft(linkedDraft);
  }
  const [localAttachments, setLocalAttachments] = useState<DraftAttachment[]>([]);
  const [mcpResources, setMcpResources] = useState<DraftMcpResource[]>([]);
  const [mcpPicker, setMcpPicker] = useState<'prompts' | 'resources'>();
  const [mcpMenuOpen, setMcpMenuOpen] = useState(false);
  const pickerServers = useMcpComposerCatalog(mcp?.servers, mcp?.connect, mcpMenuOpen);
  const resourceAttached = (item: DraftMcpResource, context?: ComposerMcp) => context?.servers.some(({ record }) => record === item.record) === true;
  const resources = mcpResources.filter(item => resourceAttached(item, mcp));
  if (mcp && resources.length !== mcpResources.length) setMcpResources(resources);
  if (!mcp && mcpPicker) setMcpPicker(undefined);
  const draft = visual?.draft.prompt ?? speech?.text ?? localDraft;
  const attachments = visual?.draft.attachments ?? localAttachments;
  const fileCount = attachments.length + resources.length;
  const canSendWhileBusy = !image && !video && !speech && props.canSendWhileBusy;
  const hasDraft = !!draft.trim() || !media && fileCount > 0;
  const textAvailable = canSend || !!canSendWhileBusy;
  const voiceAction = voice && !props.scheduling && (!voice.emptyOnly || voice.phase || (!draft.trim() && !fileCount && !busy));
  const capture = !!voice?.emptyOnly && !!voice.phase;
  const embeddedBytes = resources.reduce((sum, item) => sum + item.size, 0);
  const byteCount = attachments.reduce((sum, item) => sum + ('file' in item ? item.file.size : 0), embeddedBytes);
  const getChatIssue = (policy: ChatAttachmentPreferences, draftFiles = attachments) => chatAttachmentIssue(policy,
    draftFiles.length + resources.length, draftFiles.flatMap(item => 'file' in item ? [item.file.size] : []), embeddedBytes);
  const draftIssue = chatPolicy && getChatIssue(chatPolicy);
  const setDraft = (prompt: string) => visual ? visual.onChange({ prompt, attachments }) : speech ? speech.onChange(prompt) : setLocalDraft(prompt);
  const setAttachments = (items: DraftAttachment[]) => visual ? visual.onChange({ prompt: draft, attachments: items }) : setLocalAttachments(items);
  const [notice, setNotice] = useState<string | { issue: ChatAttachmentIssue; policy: ChatAttachmentPreferences }>('');
  if (typeof notice !== 'string' && notice.policy !== chatPolicy) setNotice('');
  function issueText(issue: ChatAttachmentIssue, policy: ChatAttachmentPreferences) {
    switch (issue) {
      case 'disabled': return t('Chat file uploads are turned off.');
      case 'file': return t('Choose files up to {{limit}} MB each.', { limit: policy.maxFileMb });
      case 'total': return t('Add up to {{limit}} MB of attachments per message.', { limit: chatAttachmentTotalMb });
      case 'count': return t('Add up to 10 attachments per message.');
    }
  }
  const noticeText = draftIssue && chatPolicy ? issueText(draftIssue, chatPolicy)
    : typeof notice === 'string' ? notice && t(notice) : notice.policy === chatPolicy ? issueText(notice.issue, notice.policy) : '';
  const [preparing, setPreparing] = useState(false);
  const dictation = useComposerDictation(props.dictation, busy || preparing, text => setDraft(appendDictation(draft, text)));
  const dictating = dictation.phase !== undefined;
  const realtimeDictation = props.dictation?.mode === 'realtime' && dictating;
  const connectingDictation = realtimeDictation && dictation.phase === 'connecting';
  const dictateLabel = t(connectingDictation ? 'Cancel dictation' : dictation.phase === 'finishing' ? 'Finishing dictation…' : dictating ? 'Stop Dictate' : 'Dictate');
  const composerText = capture ? voice?.preview ?? '' : appendDictation(draft, dictation.preview ?? '');
  const [dragging, setDragging] = useState(false);
  const [linkInput, setLinkInput] = useState('');
  const [linkType, setLinkType] = useState('');
  const [linkError, setLinkError] = useState(false);
  const link = httpLink(linkInput);
  const picker = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const pausedDictationScroll = useRef<number | undefined>(undefined);
  const previousComposerText = useRef(composerText);
  const wasDictating = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const dragDepth = useRef(0);
  const pending = useRef(false);
  const mounted = useRef(false);
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; }, [props]);
  useLayoutEffect(() => {
    const node = textarea.current;
    if (node && composerText !== previousComposerText.current && (realtimeDictation || wasDictating.current)) {
      // Update just the textarea after React writes the value, including the final draft commit.
      node.scrollTop = pausedDictationScroll.current ?? node.scrollHeight;
    }
    if (!realtimeDictation) pausedDictationScroll.current = undefined;
    previousComposerText.current = composerText;
    wasDictating.current = realtimeDictation;
  }, [composerText, realtimeDictation]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function addFiles(files: FileList | readonly PickedFile[]) {
    if (!mounted.current || capture || pending.current || (media && busy) || !files.length) return;
    const policy = chatPolicyFor(latest.current);
    if (policy && !policy.uploadsEnabled) { setNotice({ issue: 'disabled', policy }); return; }
    if (speech) {
      if (dictation.active()) return;
      pending.current = true;
      setPreparing(true);
      try {
        const { text, issue } = await importSpeechText([...files].filter(file => file instanceof File));
        const current = latest.current.speech;
        if (!mounted.current || !current) return;
        if (text) current.onChange(mergeSpeechText(current.text, text));
        setNotice(issue);
      } finally { pending.current = false; if (mounted.current) setPreparing(false); }
      return;
    }
    const nextId = Math.max(0, ...attachments.map(item => item.id)) + 1;
    const added: DraftAttachment[] = [...files].map((file, index) => ({ id: nextId + index, ...(file instanceof File
      ? { name: file.name, file, mediaType: fileMediaType(file) } : file) }));
    if (image && added.some(item => !item.mediaType.startsWith('image/') || 'file' in item && !item.file.size)) { setNotice('Choose an image file.'); return; }
    if (video && added.some(item => !isVideoInputMedia(item.mediaType) || 'file' in item && !item.file.size)) { setNotice('Choose a non-empty image, video, or audio file.'); return; }
    const next = [...attachments, ...added];
    if (policy) {
      const issue = getChatIssue(policy, next);
      if (issue) { setNotice({ issue, policy }); return; }
    } else {
      if (next.length > attachmentCountLimit) { setNotice('Add up to 10 attachments per message.'); return; }
      if (byteCount + added.reduce((sum, item) => sum + ('file' in item ? item.file.size : 0), 0) > attachmentByteLimit) {
        setNotice('Add up to 10 MB of files per message.'); return;
      }
    }
    setAttachments(next);
    setNotice('');
  }

  function addLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (capture || visual && busy) return;
    if (!link) { setLinkError(true); return; }
    if (fileCount >= attachmentCountLimit) { setNotice('Add up to 10 attachments per message.'); dialog.current?.close(); return; }
    const item = { id: Math.max(0, ...attachments.map(item => item.id)) + 1, name: `${link.host}${link.pathname === '/' ? '' : link.pathname}`,
      url: link.href, mediaType: linkType || linkMediaType(link) };
    setAttachments([...attachments, item]);
    setNotice('');
    dialog.current?.close();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (world) {
      if (!world.ready || !draft.trim() || pending.current || dictation.active()) return;
      const issue = fileCount ? 'Remove attachments before sending a world prompt.' : world.submit(draft);
      setNotice(issue ?? '');
      if (!issue) setDraft('');
      return;
    }
    if (voiceAction) {
      if (voice.phase === 'active' && voice.sendText && draft.trim() && !fileCount) {
        try { voice.sendText(draft.trim()); setDraft(''); setNotice(''); }
        catch (error) { setNotice(error instanceof Error ? error.message : 'Could not send the voice turn.'); }
        return;
      }
      if (voice.phase === 'active' && !draft.trim() && !fileCount) voice.manualTurn?.();
      return;
    }
    if (!hasDraft || draftIssue || !textAvailable || busy && !canSendWhileBusy || pending.current || dictation.active()) return;
    const mediaComposer = image ?? video ?? speech;
    if (mediaComposer) { setNotice(''); mediaComposer.onSend(); return; }
    try { await sendText(draft); }
    catch (error) { if (mounted.current && !(error instanceof InvalidChatAttachments)) setNotice(props.scheduling ? 'Could not save schedule.' : 'Could not prepare the attachments.'); }
  }

  async function sendText(text: string, signal?: AbortSignal) {
    if (pending.current || !textAvailable || busy && (!canSendWhileBusy || signal) || dictation.active()) throw new Error('The composer is unavailable.');
    const policy = chatPolicyFor(latest.current);
    if (!policy) throw new Error('The composer is unavailable.');
    validateDraft(policy);
    pending.current = true;
    setPreparing(true);
    setNotice('');
    try {
      const parts = await composeAttachmentParts(text, attachments, convert, signal);
      signal?.throwIfAborted();
      const current = latest.current;
      if (!mounted.current || current.image || current.video || current.speech || (!current.canSend && (!current.canSendWhileBusy || signal))
        || resources.some(item => !resourceAttached(item, current.mcp))) {
        throw new Error('The composer is unavailable.');
      }
      validateDraft(current.attachmentPreferences);
      await current.onSend([...parts, ...resources.flatMap(item => item.parts)]);
      // A prompt runs as its own turn; leave any unsent text draft intact.
      if (!signal) setDraft('');
      setAttachments([]);
      setMcpResources([]);
    } finally { pending.current = false; if (mounted.current) setPreparing(false); }

    function validateDraft(policy: ChatAttachmentPreferences) {
      const issue = getChatIssue(policy);
      if (issue) throw new InvalidChatAttachments(issueText(issue, policy));
    }
  }

  function attachResource(record: McpServerRecord, uri: string, label: string, output: McpOutput) {
    if (!mcp?.servers.some(entry => entry.record === record)) return 'This MCP server is no longer connected.';
    const parts: AttachmentPart[] = output.text.trim() ? [{ type: 'text', text: `\n\nMCP resource: ${JSON.stringify(label)}\n${output.text}`,
      providerMetadata: { streaik: { attachmentName: label } } }] : [];
    for (const url of output.images) parts.push({ type: 'file', mediaType: url.slice(5, url.indexOf(';')), url, filename: label });
    if (!parts.length) return 'The resource has no supported content.';
    const same = resources.find(item => item.record === record && item.uri === uri);
    const size = parts.reduce((sum, part) => {
      if (part.type === 'text') return sum + new TextEncoder().encode(part.text).length;
      const payloadLength = part.url.length - part.url.indexOf(',') - 1;
      const padding = part.url.endsWith('==') ? 2 : part.url.endsWith('=') ? 1 : 0;
      return sum + Math.floor(payloadLength * 3 / 4) - padding;
    }, 0);
    if (!same && fileCount >= attachmentCountLimit) return 'Add up to 10 attachments per message.';
    if (chatPolicy && exceedsChatAttachmentTotal(byteCount - (same?.size ?? 0) + size)) return issueText('total', chatPolicy);
    setMcpResources([...resources.filter(item => item !== same), { record, uri, label, parts, size }]);
    setNotice('');
  }

  return <>
    {(!!badges?.length || hasUsage) && <div className="chat-composer-meta">
      {!!badges?.length && <ul className="chat-attachments chat-context-badges" aria-label={t('Active chat context')}>
        {badges.map(badge => <li key={badge.key}><AttachmentChip icon={badge.icon} artwork={badge.artwork} name={badge.label}>
          <Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: badge.removeName ?? badge.label })} disabled={busy || preparing || badge.disabled} onClick={badge.remove}>
            <ChatIcon name="close" />
          </Button>
        </AttachmentChip></li>)}
      </ul>}
      {hasUsage && <ComposerUsage {...usage} preparing={preparing} />}
    </div>}
    <form className="chat-composer" onSubmit={submit} aria-label={t(image ? 'Image composer' : video ? 'Video composer' : speech ? 'Speech composer' : 'Message composer')} data-file-drag={allowFileUploads && dragging || undefined}
      onDragEnter={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dragDepth.current++;
        if (allowFileUploads && !capture && !pending.current && !(media && busy) && !(speech && dictating)) setDragging(true);
      }} onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = !allowFileUploads || capture || pending.current || media && busy || speech && dictating ? 'none' : 'copy';
      }} onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }} onDrop={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        void addFiles(event.dataTransfer.files);
      }}>
      {fileCount > 0 && <ul className="chat-attachments" aria-label={t('Attachments')}>
        {attachments.map(item => <li key={item.id}>
          <AttachmentChip name={item.name} url={'url' in item ? httpLink(item.url) : undefined}
            note={'file' in item && convert ? t(isTextAttachment(item.mediaType) ? 'As text'
              : canExtractFileText(item.mediaType, true) ? 'Try as text' : 'Original file') : undefined}>
            <Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: item.name })} disabled={preparing || !!visual && busy}
              onClick={() => { setAttachments(attachments.filter(other => other.id !== item.id)); setNotice(''); }}><ChatIcon name="close" /></Button>
          </AttachmentChip>
        </li>)}
        {resources.map(item => <li key={JSON.stringify([item.record.id, item.uri])}>
          <AttachmentChip name={item.label} icon="docs" note={t('MCP resource')}>
            <Button type="button" variant="subtle" aria-label={t('Remove {{name}}', { name: item.label })} disabled={preparing}
              onClick={() => setMcpResources(resources.filter(other => other !== item))}><ChatIcon name="close" /></Button>
          </AttachmentChip>
        </li>)}
      </ul>}
      {camera && (frame || attachVideo) && <LiveCameraPreview frame={frame} attach={attachVideo}
        failed={() => { setCamera(false); setNotice('Camera access is unavailable.'); }} />}
      <Textarea ref={textarea} aria-label={t(image ? 'Image prompt' : video ? 'Video prompt' : speech ? 'Speech text' : 'Message')}
        placeholder={t(image ? 'Describe a new image' : video ? 'Describe a new video' : speech ? 'Enter text to generate speech'
          : world ? world.phase ? 'Send a message to steer the world' : 'Describe a world to generate' : 'Ask anything')} rows={media ? 3 : 2}
        value={composerText} readOnly={capture || dictating || preparing || media && busy}
        onPaste={event => {
          if (!active || speech || world || event.currentTarget.readOnly || !event.clipboardData) return;
          const { files, items } = event.clipboardData;
          const pasted = files.length ? [...files] : Array.from(items).flatMap(item => {
            const file = item.kind === 'file' ? item.getAsFile() : null;
            return file ? [file] : [];
          });
          if (!pasted.length) return;
          event.preventDefault();
          void addFiles(pasted);
        }}
        onScroll={event => {
          if (!realtimeDictation) return;
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          pausedDictationScroll.current = scrollHeight - clientHeight - scrollTop <= 2 ? undefined : scrollTop;
        }}
        onChange={event => { if (!dictation.active()) setDraft(event.currentTarget.value); }} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!dictation.active()) event.currentTarget.form?.requestSubmit();
          }
        }} />
      {allowFileUploads && dragging && <span className="chat-drop-label" aria-hidden="true">{t(speech ? 'Drop files to import text' : 'Drop files to attach')}</span>}
      {noticeText && <p className="chat-attachment-notice" role="alert">{noticeText}</p>}
      {dictation.error && <p className="chat-attachment-notice" role="alert">{t(dictation.error)}</p>}
      {props.dictation?.mode === 'realtime' && <span className="chat-microphone-progress" role="status">{connectingDictation && t('Connecting microphone…')}</span>}
      {preparing && <p className="chat-attachment-notice" role="status">{t('Preparing attachments…')}</p>}
      <div className="chat-composer-actions">
        {active && !world && <ComposerAttachmentMenu label={plusLabel} container={props.menuContainer} side={visual ? 'bottom' : 'top'}
          disabled={capture || preparing || media && busy || !!speech && dictating} icon={speech ? 'attachment' : 'add'} direct={!!speech && !browseFiles}
           onSelectFile={allowFileUploads ? () => picker.current?.click() : undefined} onSearchFiles={canSearchFiles ? () => setFilePicker(true) : undefined}>
          {deferDialog => <>
            {!speech && <Menu.Item className="chat-menu-item" aria-haspopup="dialog" onSelect={() => deferDialog(() => {
              setLinkInput(''); setLinkType(''); setLinkError(false);
              dialog.current?.showModal();
            })}><ChatIcon name="link" />{t('Link')}</Menu.Item>}
            {mcp && <ComposerContextMenu label={t('Model Context')} icon="mcp" choices={mcp} openPicker={mcp.open}
              disabled={preparing} deferDialog={deferDialog} container={props.menuContainer} onOpenChange={setMcpMenuOpen} leading={<>
                <Menu.Item className="chat-menu-item" aria-haspopup="dialog" disabled={dictating || !mcp.servers.some(({ discovery }) => discovery.prompts.length > 0)}
                  onSelect={() => deferDialog(() => setMcpPicker('prompts'))}><ChatIcon name="compose" />{t('Prompts')}</Menu.Item>
                <Menu.Item className="chat-menu-item" aria-haspopup="dialog" disabled={!hasMcpPickerResources(pickerServers)}
                  onSelect={() => deferDialog(() => setMcpPicker('resources'))}><ChatIcon name="docs" />{t('Resources')}</Menu.Item>
              </>} />}
            {skills && <ComposerContextMenu label={t('Skills')} icon="docs" choices={skills} openPicker={skills.open}
              disabled={preparing} deferDialog={deferDialog} container={props.menuContainer} />}
            {plugins && <ComposerContextMenu label={t('Plugins')} icon="plugins" choices={plugins}
              disabled={preparing} deferDialog={deferDialog} container={props.menuContainer} />}
          </>}
        </ComposerAttachmentMenu>}
        <input ref={picker} type="file" multiple hidden disabled={!allowFileUploads} accept={image ? 'image/*' : video ? videoAttachmentAccept : speech ? speechFileAccept : undefined} onChange={event => {
          if (event.currentTarget.files) void addFiles(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
        {image || video || speech ? <Button className="chat-composer-icon" type="button" variant="subtle" aria-label={t(image ? 'Image settings' : video ? 'Video settings' : 'Speech settings')}
          title={t(image ? 'Image settings' : video ? 'Video settings' : 'Speech settings')} aria-haspopup="dialog" disabled={busy} onClick={(visual ?? speech)?.onSettings}><ChatIcon name="settings" /></Button> : <>
          <span className="chat-composer-settings"><Button className="chat-composer-icon" type="button" variant="subtle" aria-label={t('Chat settings')}
            title={t('Chat settings')} aria-haspopup="dialog" onClick={props.onChatSettings}><ChatIcon name="settings" /></Button></span>
          {reasoning && <Tooltip content={t('Reasoning level')} visualOnly><span className="chat-composer-reasoning">
            <Select label={t('Reasoning level')} value={reasoning.value} disabled={busy || preparing}
              options={[{ value: 'none', label: t('Default') }, { value: 'low', label: t('Low') },
                { value: 'medium', label: t('Medium') }, { value: 'high', label: t('High') }]}
              onValueChange={value => {
                const level = reasoningLevels.find(level => level === value);
                if (level) reasoning.onChange(level);
              }} />
          </span></Tooltip>}
          <Button className="chat-composer-icon" type="button" variant="subtle" aria-label={t('View context')}
            title={t('View context')} aria-haspopup="dialog" onClick={props.onViewContext}><ChatIcon name="info" /></Button>
        </>}
        <div className="chat-composer-submit">
          {props.dictation !== undefined && (!voice || voice.emptyOnly && !voice.phase) && <Button className="chat-composer-icon" type="button" aria-label={dictateLabel}
            title={connectingDictation ? `${t('Connecting microphone…')} · ${dictateLabel}` : dictateLabel}
            aria-pressed={dictating} aria-busy={connectingDictation || dictation.phase === 'finishing' || undefined} variant={dictating ? 'primary' : 'subtle'}
            disabled={dictation.phase === 'finishing' || !props.dictation || busy || preparing || !!voice?.phase} onClick={() => { if (!pending.current) void dictation.toggle(); }}>
            {connectingDictation ? <span className="chat-spinner" aria-hidden="true" /> : <ChatIcon name={dictating ? 'stop' : 'mic'} />}
          </Button>}
          {world ? <>
            {world.phase && <Button className="chat-send" type="button" aria-label={t('Stop realtime world')} title={t('Stop realtime world')}
              aria-busy={world.phase === 'closing' || undefined} disabled={world.phase === 'closing'} onClick={world.stop}><ChatIcon name="stop" /></Button>}
            <Button className="chat-send" type="submit" variant="primary" aria-label={t(world.phase ? 'Send' : 'Realtime')}
              title={t(world.phase ? 'Send' : 'Realtime')} disabled={!world.ready || !draft.trim()}>
              {world.phase ? <ChatIcon name="send" /> : <svg className="chat-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M4 10v4m4-7v10m4-14v18m4-14v10m4-7v4" /></svg>}
            </Button>
          </> : voiceAction ? <>{voice.phase === 'active' && <>
            {voice.mute && <Button className="chat-composer-icon" type="button" variant={voice.muted ? 'primary' : 'subtle'}
              aria-label={micLabel} title={micLabel} disabled={voice.microphoneAvailable === false} onClick={voice.mute}>
              <ChatIcon name={voice.muted ? 'micOff' : 'mic'} />
            </Button>}
            {(frame || attachVideo) && <Button className="chat-composer-icon" type="button" variant={camera ? 'primary' : 'subtle'} aria-label={cameraLabel}
              title={cameraLabel} disabled={!navigator.mediaDevices?.getUserMedia} onClick={() => setCamera(value => !value)}><ChatIcon name="videos" /></Button>}
            {voice.interrupt && <Button type="button" variant="subtle" onClick={voice.interrupt}>{t('Interrupt')}</Button>}
            {voice.sendText && draft.trim() && !fileCount && <Button type="submit" variant="subtle">{t('Send')}</Button>}
          </>}<Button key="voice" className="chat-send" type="button" variant="primary" aria-label={voiceLabel} title={voiceLabel}
            aria-pressed={!!voice.phase} aria-busy={voice.phase === 'connecting' || voice.phase === 'closing' || undefined}
            disabled={voice.phase === 'closing' || !voice.phase && (busy || !canSend || preparing || dictating)}
            onClick={() => { if (voice.phase) voice.stop(); else if (!pending.current && !dictation.active()) voice.start(); }}>{voice.phase ? <ChatIcon name="stop" /> :
              <svg className="chat-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M4 10v4m4-7v10m4-14v18m4-14v10m4-7v4" /></svg>}</Button>
          </> : busy && onStop && (!canSendWhileBusy || !hasDraft) ? <Button key="stop" className="chat-send" type="button" aria-label={t('Stop')} title={t('Stop')}
            onClick={onStop}><ChatIcon name="stop" /></Button>
          : <Button key="send" className="chat-send" type="submit" variant="primary" aria-label={t(props.scheduling ? 'Schedule' : 'Send')} title={t(props.scheduling ? 'Schedule' : 'Send')}
            disabled={!!draftIssue || busy && !canSendWhileBusy || !textAvailable || preparing || dictating || !hasDraft}><ChatIcon name={props.scheduling ? 'timer' : 'send'} /></Button>}
        </div>
      </div>
    </form>
    {browseFiles && filePicker && <FilePicker accepts={acceptsFile} onPick={files => { void addFiles(files); }} close={() => setFilePicker(false)} />}
    {mcp && mcpPicker && <McpComposerPicker mode={mcpPicker} servers={pickerServers} canSend={canSend && !dictating && !draftIssue} connect={mcp.connect}
      formElicitation={mcp.formElicitation} onPrompt={sendText} onResource={attachResource} close={() => setMcpPicker(undefined)} />}
    {!speech && <dialog ref={dialog} className="chat-settings chat-link-dialog" aria-labelledby={`${id}-link-title`}>
      <form onSubmit={addLink}>
        <header className="chat-settings-header"><h2 id={`${id}-link-title`}>{t('Link')}</h2></header>
        <div className="chat-link-fields">
          <label htmlFor={`${id}-url`}>{t('URL')}</label>
          <input id={`${id}-url`} type="url" autoFocus required maxLength={4096} placeholder="https://" value={linkInput}
            aria-invalid={linkError || undefined} onChange={event => { setLinkInput(event.currentTarget.value); setLinkError(false); }} />
          {!visual && <><label htmlFor={`${id}-type`}>{t('Link type')}</label>
          <select id={`${id}-type`} value={linkType} onChange={event => setLinkType(event.currentTarget.value)}>
            <option value="">{t('Automatic')}</option>
            {['text/html', 'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'].map(type => <option value={type} key={type}>{type}</option>)}
          </select></>}
          {linkError && <p role="alert">{t('Enter an HTTP or HTTPS URL without credentials.')}</p>}
        </div>
        <footer className="chat-tool-footer">
          <Button type="button" variant="subtle" onClick={() => dialog.current?.close()}>{t('Cancel')}</Button>
          <Button type="submit" variant="primary">{t('Add')}</Button>
        </footer>
      </form>
    </dialog>}
  </>;
}
import { LiveCameraPreview } from './LiveCameraPreview';
