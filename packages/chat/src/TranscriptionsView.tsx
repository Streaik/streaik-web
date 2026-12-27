import { GatewayError, isLiveTranscriptionModel, supportsFileTranscription, transcriptionDetails, transcriptionFileAccept, transcriptionMediaType, transcriptionResult, transcriptionUploadLimit, usesTranscriptionWebSocket } from '@streaik/gateway';
import type { CatalogModel, Gateway, GatewayTranscriptionEndpoint, Transcript } from '@streaik/gateway';
import { Button, JsonViewer, TabList, Tooltip } from '@streaik/themes';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { assignedAgent } from './agentCatalog';
import { useAgents } from './AgentsProvider';
import { AssistantSpeaker } from './AssistantSpeaker';
import { AudioCardHeader } from './AudioCardHeader';
import { ChatIcon } from './ChatIcon';
import { useFileLibrary } from './FileLibraryProvider';
import { FilePicker } from './FilePicker';
import { ComposerAttachmentMenu } from './ComposerAttachmentMenu';
import { isRemoteFile } from './fileLibrary';
import { CostBadge } from './MessageActions';
import { MessageClock } from './MessageTime';
import { mediaCost, MediaDetails, MediaDetailsButton } from './MediaDetails';
import { ModelPicker } from './ModelPicker';
import type { ModelFavorites } from './ModelPicker';
import { defaultAgentModelIds } from './modelSelection';
import { browserNumberFormat, useAppTranslation } from './i18n';
import { runMicrophone } from './liveTranscription';
import { dictationFormat, recordDictation } from './microphone';
import { maxSplittableFileBytes, mergeTranscriptionChunks, splitTranscription } from './splitTranscription';
import { contentStorageMessage } from './contentStorage';
import type { ContentStorage, StorageMode } from './contentStorage';
import type { SavedTranscript } from './transcriptionLibrary';
import { liveTranscriptionOptions, transcriptionPickerModels, useTranscriptionPreferences } from './transcriptionPreferences';
import { hasTranscriptionSettings, TranscriptionSettingsDialog } from './TranscriptionSettingsDialog';
import type { TranscriptionSplitPreferences } from './transcriptionSplitPreferences';
import { useCatalogSearch } from './useCatalogSearch';
import { linkedModelMissing, linkedPromptNeedsInput, unavailableLinkedModel, useLaunchPrompt, useModelPickerSelection } from './useModelLaunch';
import type { ModelLaunch } from './useModelLaunch';
import './images.css';
import './transcriptions.css';

type Target = { route: GatewayTranscriptionEndpoint; model: string };
type Item = { id: string; file: File; issue?: string; dictation?: Target };
type Tab = 'finished' | 'streaming';
type Phase = 'upload' | 'streaming-upload' | 'connecting' | 'listening' | 'finishing' | 'dictate-connecting' | 'dictating' | 'dictate-finishing';
type Preview = { model: string; text: string; partial?: string };
type Operation = { abort: AbortController; stop?: AbortController; mode: 'upload' | 'live' | 'dictate'; setMuted?: (muted: boolean) => void };
const errorMessage = (error: unknown, fallback: string) => error instanceof GatewayError ? error.message : fallback;
const wholeSeconds = browserNumberFormat({ maximumFractionDigits: 0 });
const segmentSeconds = browserNumberFormat({ minimumFractionDigits: 1, maximumFractionDigits: 1 });
const transcriptSearchDocument = ({ model, name, transcript }: SavedTranscript) => ({ title: `${model} ${name}`, text: transcript.text });
const audioExtensions = transcriptionFileAccept.split(',').filter(type => type.startsWith('.'));

function TranscriptCard({ item, showProviderLogo, menuContainer, remove, onError }: {
  item: SavedTranscript; showProviderLogo: boolean; menuContainer: HTMLDivElement | null; remove: () => void; onError: () => void;
}) {
  const { t } = useAppTranslation();
  const { transcript, name, model, timestamp } = item;
  const cost = mediaCost(transcript) ?? mediaCost(transcript.transcriptionResponse);
  const [details, setDetails] = useState(false);
  const copyLabel = t('Copy');
  const downloadLabel = t('Download');
  function download() {
    const url = URL.createObjectURL(new Blob([transcript.text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${name.replace(/\.[^.]+$/, '')}.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const actions = <>
      <button type="button" className="chat-row-button" aria-label={copyLabel} title={copyLabel} onClick={() => {
        if (!navigator.clipboard) { onError(); return; }
        void navigator.clipboard.writeText(transcript.text).catch(onError);
      }}><ChatIcon name="copy" /></button>
      <button type="button" className="chat-row-button" aria-label={downloadLabel} title={downloadLabel} onClick={download}>
        <ChatIcon name="download" />
      </button>
    </>;
  const text = transcript.text || t('No speech detected.');
  return <article className="transcription-card">
    <AudioCardHeader model={model} description={name} timestamp={timestamp} name={name} showProviderLogo={showProviderLogo}
      menuContainer={menuContainer} onDelete={remove} badges={<>
        {transcript.language?.trim() && <span className="chat-badge" title={t('Language')}>{transcript.language}</span>}
        {transcript.durationInSeconds !== undefined && <span className="chat-badge">{wholeSeconds.format(transcript.durationInSeconds)} s</span>}
        <CostBadge cost={cost} />
      </>} />
    <div className="audio-card-preview">{text}</div>
    <footer className="catalog-card-footer media-card-footer"><MediaDetailsButton name={name} onClick={() => setDetails(true)} />{actions}</footer>
    {details && renderDetails()}
  </article>;

  function renderDetails() {
    const warnings = transcript.transcriptionResponse?.warnings;
    const sources = transcript.sourceResponses;
    const { words, usage } = transcriptionDetails(transcript);
    const extra = [];
    if (transcript.segments.length) extra.push({ id: 'segments', label: t('Segments'), content: <ol className="transcription-segments">
      {transcript.segments.map((segment, index) => <li key={index}>
        <strong>{segmentSeconds.format(segment.startSecond)}–{segmentSeconds.format(segment.endSecond)} s{segment.speaker ? ` · ${t('Speaker')} ${segment.speaker}` : ''}</strong> {segment.text}
      </li>)}
    </ol> });
    if (words) extra.push({ id: 'words', label: t('Words'), content: <JsonViewer value={words} label={t('Words')} /> });
    if (usage) {
      const label = t('Usage', { context: 'transcription' });
      extra.push({ id: 'usage', label, content: <JsonViewer value={usage} label={label} /> });
    }
    if (Array.isArray(warnings) && warnings.length) extra.push({ id: 'warnings', label: t('Warnings'), content: <JsonViewer value={warnings} /> });
    if (sources?.length) extra.push({ id: 'sources', label: t('Sources'), content: <JsonViewer value={sources} /> });
    return <MediaDetails title={t('Transcriptions')} model={model} timestamp={timestamp} cost={cost} audio={{ kind: 'transcription', showProviderLogo }}
      result={transcript.transcriptionResponse ?? transcript} action={actions} onClose={() => setDetails(false)} extra={extra}
      primary={{ id: 'text', label: t('Text'), content: <pre className="media-details-text">{text}</pre> }} />;
  }
}

export default function TranscriptionsView({ gateway, scope, library, storageMode, route, toolbar, menuContainer, catalog, loading, status, blocked, splitting, launch, showVoiceModels, showProviderLogo, favorites }: {
  gateway: Gateway; scope?: string; library?: ContentStorage['transcriptions']; storageMode: StorageMode; route: GatewayTranscriptionEndpoint; toolbar: HTMLDivElement | null;
  menuContainer: HTMLDivElement | null; catalog?: readonly CatalogModel[]; loading: boolean; status?: string; blocked: boolean; splitting: TranscriptionSplitPreferences; launch?: ModelLaunch;
  showVoiceModels: boolean; showProviderLogo: boolean; favorites: ModelFavorites;
}) {
  const { t } = useAppTranslation();
  const agent = assignedAgent(useAgents(), 'transcription');
  const id = useId();
  const [settings, change] = useTranscriptionPreferences(scope);
  const [tab, setTab] = useState<Tab>('finished');
  const [queue, setQueue] = useState<Item[]>([]);
  const [items, setItems] = useState<SavedTranscript[]>([]);
  const [query, setQuery] = useState('');
  const sortedItems = useMemo(() => [...items].sort((a, b) => b.timestamp - a.timestamp), [items]);
  const { results, message: searchMessage } = useCatalogSearch(sortedItems, query, transcriptSearchDocument);
  const [preview, setPreview] = useState<Preview>();
  const [phase, setPhase] = useState<Phase>();
  const [muted, setMuted] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [libraryError, setLibraryError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const browseFiles = !!useFileLibrary()?.scope;
  const [filePicker, setFilePicker] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const dictateWarning = useRef<HTMLDialogElement>(null);
  const skipWarning = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const operation = useRef<Operation>(null);
  const enabled = !blocked && !loading;
  const fileLimit = transcriptionUploadLimit(route);
  const available = transcriptionPickerModels(catalog ?? [], route);
  const { models, selected, setSelectedIds } = useModelPickerSelection(available, false, showVoiceModels, defaultAgentModelIds(agent), launch,
    settings.model === undefined ? undefined : settings.model ? [settings.model] : []);
  const selectedModel = selected[0];
  const fileModel = selectedModel && supportsFileTranscription(route, selectedModel) ? selectedModel : undefined;
  // Dictation transcribes a finished clip, even when uploaded files are set to stream.
  const dictateRoute = route === '/api/transcriptions/stream' ? '/api/transcriptions' : route;
  const dictateModel = selectedModel && supportsFileTranscription(dictateRoute, selectedModel) ? selectedModel : undefined;
  const taggedLive = selectedModel?.tags.includes('realtime');
  const liveModel = selectedModel && taggedLive && isLiveTranscriptionModel(selectedModel.id, taggedLive) ? selectedModel : undefined;
  const hasSettings = hasTranscriptionSettings(route, fileModel?.id, liveModel?.id);
  const busy = phase !== undefined;
  const uploading = phase === 'upload' || phase === 'streaming-upload';
  const live = phase === 'connecting' || phase === 'listening' || phase === 'finishing';
  const hasPreviewText = !!(preview?.text.trim() || preview?.partial?.trim());
  const streamingAvailable = live || phase === 'streaming-upload' || hasPreviewText;
  const activeTab = streamingAvailable ? tab : 'finished';
  const dictating = phase === 'dictate-connecting' || phase === 'dictating' || phase === 'dictate-finishing';
  const canCapture = !!globalThis.navigator?.mediaDevices?.getUserMedia;
  const canRecord = canCapture && !!dictationFormat();
  const liveSocket = liveModel && usesTranscriptionWebSocket(liveModel.id, true);
  const canLive = !!liveModel && canCapture && (liveSocket
    ? typeof WebSocket !== 'undefined' && typeof AudioWorkletNode !== 'undefined' : typeof RTCPeerConnection !== 'undefined');
  const canSubmit = enabled && !busy && queue.some(item => item.dictation || fileModel);
  const modelIssue = linkedModelMissing(launch, models) ? unavailableLinkedModel : '';
  const launchNotice = useLaunchPrompt(launch, enabled, () => {}, modelIssue || linkedPromptNeedsInput);

  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    if (library) void library.list(controller.signal).then(saved => {
      if (current) setItems(items => [...items, ...saved.filter(row => !items.some(item => item.id === row.id))]);
    }).catch((error: unknown) => { if (current) setLibraryError(contentStorageMessage(error, 'Could not load saved transcriptions.')); });
    return () => { current = false; controller.abort(); operation.current?.abort.abort(); };
  }, [library]);

  useEffect(() => {
    if (blocked && !loading) operation.current?.abort.abort();
  }, [blocked, loading]);

  useEffect(() => {
    if (!hasSettings) setShowSettings(false);
  }, [hasSettings]);

  function add(files: FileList | readonly File[]) {
    if (operation.current) return;
    setError('');
    let rejected = false;
    const limit = splitting.enabled ? maxSplittableFileBytes : fileLimit;
    const next = Array.from(files).flatMap(file => {
      const type = transcriptionMediaType(file);
      if (!type || !file.size || file.size > limit) { rejected = true; return []; }
      return [{ file, id: crypto.randomUUID() }];
    });
    if (rejected) setError(splitting.enabled ? 'Some files were empty, unsupported, or over 100 MB.' : 'Some files were empty, unsupported, or too large. Enable file splitting for larger audio files.');
    setQueue(items => [...items, ...next]);
  }

  async function store(name: string, model: string, transcript: Transcript, audio?: Blob) {
    const timestamp = Date.now();
    const item: SavedTranscript = { id: crypto.randomUUID(), name, model, timestamp, audio,
      transcript: { ...transcript, transcriptionResponse: transcript.transcriptionResponse ?? transcriptionResult(transcript, model, new Date(timestamp).toISOString()) } };
    setItems(items => [item, ...items]);
    if (library) try { await library.save(item); }
    catch (error) { setLibraryError(contentStorageMessage(error, storageMode === 'cloud'
      ? 'This transcript is available now but could not be saved to cloud storage.'
      : 'This transcript is available now but could not be saved on this device.')); }
  }

  async function remove(id: string) {
    try {
      if (library) await library.remove(id);
      setItems(items => items.filter(item => item.id !== id));
    } catch (error) { setLibraryError(contentStorageMessage(error, 'Could not delete the saved transcript.')); }
  }

  async function transcribeFile(item: Item, target: Target, signal: AbortSignal) {
    const { file, id } = item;
    const streaming = target.route === '/api/transcriptions/stream';
    if (streaming) setPreview({ model: target.model, text: '' });
    try {
      const send = (part: File, before = '') => gateway.transcribe(target.route, target.model, part, {
        providerOptions: settings.providerOptions, timestampGranularities: settings.timestampGranularities,
      }, signal,
        chunk => setPreview({ model: target.model, text: [before, chunk].filter(Boolean).join(' ') }));
      let transcript: Transcript;
      const limit = Math.min(transcriptionUploadLimit(target.route), splitting.maxChunkSizeMb * 1024 * 1024);
      if (!item.dictation && file.size > limit && splitting.enabled) {
        const results: Parameters<typeof mergeTranscriptionChunks>[0][number][] = [];
        for await (const { file: part, offset, end } of splitTranscription(file, limit, splitting.overlap, signal)) {
          results.push({ transcript: await send(part, streaming ? mergeTranscriptionChunks(results).text : ''), offset, end });
        }
        transcript = mergeTranscriptionChunks(results);
      } else transcript = await send(file);
      signal.throwIfAborted();
      if (streaming) setPreview({ model: target.model, text: transcript.text });
      await store(file.name, target.model, transcript, file.slice(0, file.size, transcriptionMediaType(file)));
      setQueue(items => items.filter(item => item.id !== id));
    } catch (error) {
      if (signal.aborted) return;
      const issue = errorMessage(error, item.dictation ? 'Could not transcribe the dictation. Use Send to retry.' : 'The file could not be transcribed.');
      setQueue(items => items.map(item => item.id === id ? { ...item, issue } : item));
    }
  }

  async function upload() {
    if (!canSubmit || operation.current) return;
    const abort = new AbortController();
    operation.current = { abort, mode: 'upload' };
    const { signal } = abort;
    const streaming = route === '/api/transcriptions/stream' && !!fileModel && queue.some(item => !item.dictation);
    setError(''); setPhase(streaming ? 'streaming-upload' : 'upload'); setTab(streaming ? 'streaming' : 'finished');
    setQueue(items => items.map(item => ({ ...item, issue: undefined })));
    try {
      for (const item of queue) {
        if (signal.aborted) break;
        const target = item.dictation ?? (fileModel && { route, model: fileModel.id });
        if (target) await transcribeFile(item, target, signal);
        else setQueue(items => items.map(entry => entry.id === item.id ? { ...entry, issue: 'Choose a file transcription model.' } : entry));
      }
    } finally {
      operation.current = null;
      setPhase(undefined);
    }
  }

  async function startDictation() {
    if (!enabled || !dictateModel || !canRecord || operation.current) return;
    const abort = new AbortController(), stop = new AbortController();
    operation.current = { abort, stop, mode: 'dictate' };
    const target = { model: dictateModel.id, route: dictateRoute };
    const { signal } = abort;
    setError(''); setPhase('dictate-connecting');
    try {
      const file = await recordDictation(signal, stop.signal, transcriptionUploadLimit(dictateRoute), () => setPhase('dictating'));
      signal.throwIfAborted();
      const item = { id: crypto.randomUUID(), file, dictation: target };
      setQueue(items => [...items, item]);
      setTab('finished'); setPhase('upload');
      await transcribeFile(item, target, signal);
    } catch (error) {
      if (!signal.aborted) setError(errorMessage(error, 'Could not record the dictation.'));
    } finally {
      operation.current = null;
      setPhase(undefined);
    }
  }

  function dictate() {
    if (operation.current) {
      if (operation.current.mode !== 'dictate') return;
      if (phase === 'dictate-connecting') operation.current.abort.abort();
      if (phase === 'dictating') { setPhase('dictate-finishing'); operation.current.stop?.abort(); }
      return;
    }
    if (!enabled || !dictateModel || !canRecord) return;
    if (settings.skipDictateWarning) void startDictation();
    else {
      if (skipWarning.current) skipWarning.current.checked = false;
      dictateWarning.current?.showModal();
    }
  }

  async function microphone() {
    if (operation.current) {
      if (operation.current.mode !== 'live' || !operation.current.stop) return;
      if (phase === 'connecting') operation.current.abort.abort();
      if (phase === 'listening') { setPhase('finishing'); operation.current.stop.abort(); }
      return;
    }
    if (!enabled || !liveModel || !canLive) return;
    const abort = new AbortController(), stop = new AbortController();
    const current: Operation = { abort, stop, mode: 'live' };
    operation.current = current;
    const name = t('Microphone transcription');
    const model = liveModel.id;
    const snapshotOnly = model.startsWith('speechall/');
    let snapshot = '';
    let final: Transcript = { text: '', segments: [] };
    setError(''); setMuted(false); setTab('streaming'); setPreview({ model, text: '' }); setPhase('connecting');
    try {
      await runMicrophone(gateway, model, { ...liveTranscriptionOptions(model, settings), catalogRealtime: true }, { signal: abort.signal, stop: stop.signal,
        ready: setMuted => {
          if (abort.signal.aborted) return;
          current.setMuted = setMuted;
          setPhase('listening');
        },
        update(transcript, partial) {
          if (abort.signal.aborted) return;
          final = transcript;
          if (snapshotOnly) snapshot = partial;
          setPreview({ model, text: final.text, partial });
        } }, undefined, liveModel.pricing);
    } catch (error) {
      if (!abort.signal.aborted) setError(errorMessage(error, 'Could not complete microphone transcription.'));
    } finally {
      current.setMuted = undefined;
      if (!abort.signal.aborted) {
        setPreview(snapshotOnly ? { model, text: '', partial: snapshot } : { model, text: final.text });
        if (!snapshotOnly && final.text.trim()) {
          setPhase('finishing');
          await store(name, model, final);
        }
      }
      operation.current = null;
      setPhase(undefined);
    }
  }

  function toggleMute() {
    if (phase !== 'listening' || !operation.current?.setMuted) return;
    operation.current.setMuted(!muted);
    setMuted(!muted);
  }

  const phaseLabel = phase === 'connecting' ? 'Connecting microphone…'
    : phase === 'finishing' ? 'Finishing microphone transcription…' : uploading ? 'Transcribing audio…'
    : phase === 'dictate-connecting' ? 'Connecting microphone…' : phase === 'dictating' ? 'Recording dictation…'
    : phase === 'dictate-finishing' ? 'Finishing dictation…' : '';
  const notice = status || (phaseLabel && t(phaseLabel));
  const dictateLabel = t(dictating ? 'Stop Dictate' : 'Dictate');
  const muteLabel = t(muted ? 'Unmute microphone' : 'Mute microphone');
  const connecting = phase === 'connecting';
  const liveLabel = t(connecting ? 'Cancel real-time transcription' : live ? 'Stop Real-time' : 'Real-time');
  const liveIssue = !selectedModel ? 'No compatible Real-time transcription model is available.'
    : !taggedLive ? 'The selected model does not support real-time transcription.'
    : !liveModel ? 'This app cannot start a live session for the selected model.'
    : canCapture && !canLive ? 'Real-time transcription is not supported in this browser.' : '';
  const liveReason = !live && enabled && catalog && !busy && liveIssue ? t(liveIssue) : undefined;
  const liveButton = <Button className="chat-composer-icon" type="button" aria-label={liveLabel} aria-description={liveReason}
    title={liveReason ? undefined : connecting ? `${t('Connecting microphone…')} · ${liveLabel}` : liveModel ? `${liveLabel} · ${liveModel.name}` : liveLabel}
    aria-pressed={live} aria-busy={connecting || phase === 'finishing' || undefined} variant={live ? 'primary' : 'subtle'}
    disabled={live ? phase === 'finishing' : busy || !enabled || !canLive} onClick={() => void microphone()}>
    {connecting ? <span className="chat-spinner" aria-hidden="true" /> : <ChatIcon name={live ? 'stop' : 'speed'} />}
  </Button>;
  const options = ['finished', 'streaming'] as const;
  return <main className="catalog-main images-main" aria-labelledby={`${id}-heading`}>
    {toolbar && createPortal(<ModelPicker providerType="transcription" models={models} selected={selected} multiple={false} loading={loading}
      disabled={busy} onChange={ids => { setSelectedIds(ids); change({ model: ids[0] ?? null }); }} favorites={favorites} />, toolbar)}
    <div className="images-content">
      {enabled && (launchNotice || modelIssue) && <p className="chat-attachment-notice" role="status">{t(launchNotice || modelIssue)}</p>}
      <h1 id={`${id}-heading`}>{t('Transcriptions')}</h1>
      <form className="chat-composer transcription-composer" aria-label={t('Transcription composer')} data-file-drag={dragging || undefined}
        onSubmit={event => { event.preventDefault(); void upload(); }} onDragEnter={event => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault(); dragDepth.current++; if (!busy) setDragging(true);
        }} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy'; } }}
        onDragLeave={() => { if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } }}
        onDrop={event => { event.preventDefault(); dragDepth.current = 0; setDragging(false); add(event.dataTransfer.files); }}>
        <p className="transcription-hint">{t('Choose or drop audio files, or start the microphone.')}</p>
        <input ref={picker} type="file" hidden multiple accept={transcriptionFileAccept} onChange={event => {
          if (event.currentTarget.files) add(event.currentTarget.files);
          event.currentTarget.value = '';
        }} />
        {!!queue.length && <ul className="transcription-queue" aria-label={t('Audio attachments')}>
          {queue.map(({ id, file, issue }) => <li key={id}><span>{file.name}{issue && <small role="alert"> {t(issue)}</small>}</span>
            <button type="button" disabled={busy} aria-label={t('Remove {{name}}', { name: file.name })}
              onClick={() => setQueue(items => items.filter(item => item.id !== id))}><ChatIcon name="close" /></button></li>)}
        </ul>}
        <div className="chat-composer-actions">
          <ComposerAttachmentMenu label={t('Add attachments')} container={menuContainer} disabled={busy} direct={!browseFiles}
            onSelectFile={() => picker.current?.click()} onSearchFiles={browseFiles ? () => setFilePicker(true) : undefined} />
          <Button className="chat-composer-icon" type="button" variant="subtle" aria-label={t('Transcription settings')} title={t('Transcription settings')}
            aria-haspopup="dialog" onClick={() => setShowSettings(true)} disabled={busy || !hasSettings}><ChatIcon name="settings" /></Button>
          <div className="transcription-submit">
            {live ? <Button className="chat-composer-icon" type="button" aria-label={muteLabel} title={muteLabel}
              variant={muted ? 'primary' : 'subtle'} disabled={phase !== 'listening'} onClick={toggleMute}>
              <ChatIcon name={muted ? 'micOff' : 'mic'} />
            </Button> : <Button className="chat-composer-icon" type="button" aria-label={dictateLabel} title={dictateLabel}
              aria-pressed={dictating} variant={dictating ? 'primary' : 'subtle'}
              disabled={dictating ? phase === 'dictate-finishing' : busy || !enabled || !dictateModel || !canRecord} onClick={dictate}>
              <ChatIcon name={dictating ? 'stop' : 'mic'} />
            </Button>}
            {liveReason ? <Tooltip content={liveReason} visualOnly>
              <span className="transcription-disabled-action" tabIndex={0} role="group" aria-label={liveLabel} aria-description={liveReason}>
                {liveButton}
              </span>
            </Tooltip> : liveButton}
            {uploading ? <Button key="stop" type="button" className="chat-send" aria-label={t('Stop')} title={t('Stop')}
                onClick={() => operation.current?.abort.abort()}><ChatIcon name="stop" /></Button>
              : <Button key="send" type="submit" className="chat-send" variant="primary" aria-label={t('Send')} title={t('Send')}
                disabled={!canSubmit}><ChatIcon name="send" /></Button>}
          </div>
        </div>
      </form>
      {notice && <p className="chat-attachment-notice" role="status">{notice}</p>}
      {enabled && selectedModel && !busy && (!canCapture ? <p className="chat-attachment-notice">{t('Microphone access requires a secure browser context.')}</p> : <>
        {(!dictateModel || !canRecord) && <p className="chat-attachment-notice">{t(!dictateModel ? 'Dictate needs a file transcription model.' : 'Dictate recording is not supported in this browser.')}</p>}
      </>)}
      {error && <p className="chat-attachment-notice" role="alert">{t(error)}</p>}
      {libraryError && <p className="chat-attachment-notice" role="alert">{t(libraryError)}</p>}
      <section className="images-library" aria-label={t('Transcription results')}>
        <TabList className="catalog-tabs transcription-tabs" label={t('Transcription results')} moreLabel={t('More tabs')} value={activeTab} onValueChange={setTab}
          items={options.map(key => ({ value: key, id: `${id}-${key}`, panelId: `${id}-${key}-panel`,
            disabled: key === 'streaming' && !streamingAvailable,
            label: t(key === 'finished' ? 'Finished' : 'Streaming'), icon: <ChatIcon name={key === 'finished' ? 'check' : 'realtime'} /> }))} />
        <section role="tabpanel" id={`${id}-finished-panel`} aria-labelledby={`${id}-finished`} hidden={activeTab !== 'finished'}>
          {items.length > 0 && <>
            <input type="search" className="ui-input media-library-search" aria-label={t('Search transcriptions')}
              placeholder={t('Search transcriptions…')} value={query} onChange={event => setQuery(event.currentTarget.value)} />
            {results.length ? <MessageClock><div className="transcription-grid">{results.map(item =>
              <TranscriptCard key={item.id} item={item} showProviderLogo={showProviderLogo} menuContainer={menuContainer} remove={() => void remove(item.id)}
                onError={() => setError('Could not copy the transcript.')} />)}</div></MessageClock>
              : <p role="status">{t(searchMessage ?? 'No matching transcriptions.')}</p>}
          </>}
        </section>
        <section role="tabpanel" id={`${id}-streaming-panel`} aria-labelledby={`${id}-streaming`} hidden={activeTab !== 'streaming'}>
          {preview && hasPreviewText && <article className="transcription-card transcription-preview" aria-label={t('Streaming transcript')}>
            <h2><AssistantSpeaker model={preview.model} showProviderLogo={showProviderLogo} /></h2>
            <div className="transcription-copy" tabIndex={0}>{preview.text}<span className="transcription-partial">
              {preview.text && preview.partial ? ' ' : ''}{preview.partial}
            </span></div>
          </article>}
        </section>
      </section>
    </div>
    {browseFiles && filePicker && <FilePicker accepts={file => !isRemoteFile(file) && (file.mediaType.startsWith('audio/')
      || audioExtensions.some(ext => file.name.toLowerCase().endsWith(ext)))}
      onPick={files => add(files.filter(file => file instanceof File))} close={() => setFilePicker(false)} />}
    {showSettings && hasSettings && <TranscriptionSettingsDialog key={scope} initial={settings} route={route} fileModel={fileModel?.id} liveModel={liveModel?.id}
      onSave={change} onClose={() => setShowSettings(false)} />}
    <dialog className="chat-settings chat-link-dialog" ref={dictateWarning} aria-labelledby={`${id}-dictate-warning`}>
      <form method="dialog" onSubmit={event => {
        if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') !== 'continue') return;
        if (skipWarning.current?.checked) change({ skipDictateWarning: true });
        void startDictation();
      }}>
        <header className="chat-settings-header"><h2 id={`${id}-dictate-warning`}>{t('Dictate is for short messages')}</h2></header>
        <div className="chat-link-fields transcription-fields">
          <p>{t('Use Dictate for a few sentences. Use Real-time for longer meetings or conversations. Dictate sends the recording when you stop.')}</p>
          <label><input type="checkbox" ref={skipWarning} /> {t('Do not show again')}</label>
        </div>
        <div className="transcription-card-actions">
          <Button type="submit" value="cancel">{t('Cancel')}</Button>
          <Button type="submit" value="continue" variant="primary">{t('Continue recording')}</Button>
        </div>
      </form>
    </dialog>
  </main>;
}
