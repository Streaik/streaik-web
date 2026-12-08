import { GatewayError } from '@streaik/gateway';
import type { CatalogModel, Gateway } from '@streaik/gateway';
import { Button } from '@streaik/themes';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChatComposer } from './ChatComposer';
import type { ComposerDictation } from './composerDictation';
import { parseGoogleTranscript, transcriptSpeakers } from './googleSpeech';
import { useAppTranslation } from './i18n';
import type { ModelRouter } from './modelDecisions';
import { ModelPicker } from './ModelPicker';
import type { ModelFavorites } from './ModelPicker';
import { contentStorageMessage } from './contentStorage';
import type { ContentStorage } from './contentStorage';
import { speechFilename } from './speechLibrary';
import type { SavedSpeech } from './speechLibrary';
import { pcmSpeechPlayback, progressiveSpeech } from './speechPlayback';
import { readSpeechPreferences, resolveSpeechRoute, writeSpeechPreferences } from './speechPreferences';
import type { SpeechRoute } from './speechPreferences';
import { SpeechSettingsDialog } from './SpeechSettingsDialog';
import { synthesizeSpeech } from './speechSynthesis';
import { linkedModelMissing, linkedPromptModelIssue, unavailableLinkedModel, useLaunchPrompt } from './useModelLaunch';
import type { ModelLaunch } from './useModelLaunch';
import './images.css';
import './speech.css';

function SpeechClip({ item, onDelete, onPlay }: { item: SavedSpeech; onDelete: () => Promise<void>; onPlay: () => void }) {
  const { t } = useAppTranslation();
  const [url, setUrl] = useState('');
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    const next = URL.createObjectURL(item.audio);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [item.audio]);
  return <li className="speech-clip">
    <strong title={item.title}>{item.title}</strong>
    <small>{item.model}</small>
    {url && item.audio.type.startsWith('audio/') && <audio controls preload="none" src={url} aria-label={item.title} onPlay={onPlay} />}
    <div className="speech-clip-actions">
      {url && <a href={url} download={speechFilename(item)}>{t('Download')}</a>}
      <Button type="button" variant="subtle" disabled={deleting} aria-label={t('Delete {{name}}', { name: item.title })}
        onClick={async () => { setDeleting(true); try { await onDelete(); } finally { setDeleting(false); } }}>{t('Delete')}</Button>
    </div>
  </li>;
}

export default function SpeechView({ gateway, scope, library, routeOverride, toolbar, menuContainer, models, selected, onSelect, loading: loadingModels, router, status, blocked, dictation, launch, favorites }: {
  gateway: Gateway; scope?: string; library?: ContentStorage['speech']; routeOverride?: SpeechRoute; toolbar: HTMLDivElement | null;
  models: readonly CatalogModel[]; selected: CatalogModel[]; onSelect: (ids: string[]) => void;
  menuContainer: HTMLDivElement | null; loading: boolean; router?: ModelRouter; status?: string; blocked: boolean; dictation: ComposerDictation; launch?: ModelLaunch;
  favorites: ModelFavorites;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const [draft, setDraft] = useState('');
  const [settings, setSettings] = useState(() => readSpeechPreferences(scope));
  const [showSettings, setShowSettings] = useState(false);
  const [items, setItems] = useState<SavedSpeech[]>([]);
  const [loading, setLoading] = useState(!!library);
  const [historyError, setHistoryError] = useState('');
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [phase, setPhase] = useState<'choosing' | 'generating'>();
  const [preview, setPreview] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const playback = useRef<ReturnType<typeof progressiveSpeech>>(undefined);
  const pcmPlayback = useRef<ReturnType<typeof pcmSpeechPlayback>>(undefined);
  const running = useRef<AbortController>(null);
  const route = resolveSpeechRoute(routeOverride, selected[0]);
  const canSend = selected.length > 0 && !blocked;

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    if (library) void library.list(controller.signal).then(records => {
      if (!live) return;
      setItems(current => [...current, ...records.filter(item => !current.some(existing => existing.id === item.id))]);
      setLoading(false);
    }, (error: unknown) => {
      if (!live) return;
      setHistoryError(contentStorageMessage(error, 'Could not load saved speech.'));
      setLoading(false);
    });
    return () => { live = false; controller.abort(); stop(); };
  }, [library]);

  function stop() {
    running.current?.abort();
    playback.current?.close();
    pcmPlayback.current?.close();
  }

  async function generate(value = draft) {
    const text = value.trim();
    if (!text || !canSend || running.current) return;
    playback.current?.close();
    pcmPlayback.current?.close();
    const controller = new AbortController();
    running.current = controller;
    const { signal } = controller;
    const decision = router && selected.length > 1 ? router : undefined;
    // Prepare audio during Send even if Decisions must pick a winner asynchronously.
    const live = selected.some(model => resolveSpeechRoute(routeOverride, model) === 'websocket') ? pcmSpeechPlayback() : undefined;
    pcmPlayback.current = live;
    setPhase(decision ? 'choosing' : 'generating');
    setError('');
    setWarnings([]);
    try {
      let model = selected[0];
      if (decision) {
        const { endpoint, ...agent } = decision;
        const { voice, instructions, language, outputFormat, speed } = route === '/v1/audio/speech' ? { ...settings.native, language: undefined } : settings.general;
        const decisionRoute = selected.every(model => resolveSpeechRoute(routeOverride, model) === route) ? route : undefined;
        const input = JSON.stringify({ text, route: decisionRoute, voice, instructions, language, outputFormat, speed });
        const choices = selected.map(({ id, name, provider, description, tags }) => ({ value: id,
          description: JSON.stringify({ name, provider, description, tags }) }));
        const winner = await gateway.decideChoice(endpoint, { ...agent, input, choices }, signal);
        signal.throwIfAborted();
        const chosen = selected.find(({ id }) => id === winner);
        if (!chosen) throw new GatewayError('Decisions did not return one of the selected models.');
        model = chosen;
        setPhase('generating');
      }
      const actualRoute = resolveSpeechRoute(routeOverride, model);
      if (actualRoute !== 'websocket') live?.close();
      let attempted = false;
      const result = await synthesizeSpeech(gateway, actualRoute, model, text, settings, signal, { pcm: live?.append, audio: (bytes, type) => {
        if (!attempted && audio.current && !signal.aborted) {
          attempted = true;
          // A preview failure must not affect the generation or saved clip.
          try {
            playback.current = progressiveSpeech(audio.current, type, () => { playback.current = undefined; setPreview(false); });
            if (playback.current) setPreview(true);
          } catch { /* The browser will use the completed clip instead. */ }
        }
        playback.current?.append(bytes);
      } });
      signal.throwIfAborted();
      playback.current?.finish();
      const { warnings, ...audioResult } = result;
      const transcript = parseGoogleTranscript(text);
      const title = transcript?.[0].content[0]?.text ?? text;
      const item = { ...audioResult, id: crypto.randomUUID(), title: Array.from(title.trim().replace(/\s+/g, ' ')).slice(0, 72).join('') };
      setWarnings(warnings);
      setItems(current => [item, ...current]);
      setDraft('');
      if (library) try { await library.save(item); } catch (error) {
        if (!signal.aborted) setError(contentStorageMessage(error, 'Could not save the generated speech.'));
      }
      try { await live?.finish(); } catch {
        if (!signal.aborted) setError('Speech playback was interrupted. Play the saved clip to hear it in full.');
      }
    } catch (cause) {
      playback.current?.close();
      live?.close();
      if (!signal.aborted) setError(cause instanceof GatewayError ? cause.message : 'Could not generate speech.');
    } finally {
      if (running.current === controller) {
        running.current = null;
        setPhase(undefined);
      }
    }
  }

  const launchNotice = useLaunchPrompt(launch, !blocked && !loadingModels && !phase,
    text => { keepPrompt(text); void generate(text); }, linkedPromptModelIssue(launch, selected), keepPrompt);
  const modelNotice = launchNotice || (linkedModelMissing(launch, models) ? unavailableLinkedModel : '');
  function keepPrompt(text: string) { setDraft(current => current.trim() ? current : text); }

  async function remove(item: SavedSpeech) {
    try {
      if (library) await library.remove(item.id);
      setItems(current => current.filter(entry => entry.id !== item.id));
    } catch (error) { setError(contentStorageMessage(error, 'Could not delete the speech clip.')); }
  }

  return <main className="catalog-main" aria-labelledby={id}>
    {toolbar && createPortal(<ModelPicker providerType="speech" models={models} selected={selected} multiple={!!router} loading={loadingModels}
      disabled={!!phase} onChange={onSelect} favorites={favorites} />, toolbar)}
    <div className="images-content speech-content">
      <h1 id={id}>{t('Speech')}</h1>
      <ChatComposer busy={!!phase} canSend={canSend} onStop={stop} dictation={dictation} menuContainer={menuContainer}
        speech={{ text: draft, onChange: setDraft, onSettings: () => setShowSettings(true), onSend: () => { void generate(); } }} />
      {status && <p className="chat-attachment-notice" role="status">{status}</p>}
      {!blocked && modelNotice && <p className="chat-attachment-notice" role="status">{t(modelNotice)}</p>}
      {phase && <p className="chat-attachment-notice" role="status">{t(phase === 'choosing' ? 'Choosing a model…' : 'Generating speech…')}</p>}
      {error && <p className="chat-attachment-notice" role="alert">{t(error)}</p>}
      {warnings.map(message => <p key={message} className="chat-attachment-notice" role="status">{t(message)}</p>)}
      <audio className="speech-live" ref={audio} hidden={!preview} controls preload="auto" aria-label={t('Live speech playback')} />
      <section className="images-library" aria-labelledby={`${id}-library`}>
        <h2 id={`${id}-library`}>{t('My speech')}</h2>
        {loading && <p className="chat-attachment-notice" role="status">{t('Loading speech…')}</p>}
        {historyError && <p className="chat-attachment-notice" role="alert">{t(historyError)}</p>}
        {!!items.length && <ul className="speech-clips">{[...items].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).map(item =>
          <SpeechClip key={item.id} item={item} onDelete={() => remove(item)} onPlay={() => { playback.current?.close(); pcmPlayback.current?.close(); }} />)}</ul>}
      </section>
    </div>
    {showSettings && <SpeechSettingsDialog initial={settings} models={selected} route={route}
      transcriptNames={transcriptSpeakers(parseGoogleTranscript(draft)?.[0].content ?? [])}
      onSave={next => { setSettings(next); writeSpeechPreferences(scope, next); }} onClose={() => setShowSettings(false)} />}
  </main>;
}
