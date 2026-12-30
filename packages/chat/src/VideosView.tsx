import { GatewayError } from '@streaik/gateway';
import type { CatalogModel, Gateway, VideoAsset, VideoStatus } from '@streaik/gateway';
import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { assignedAgent } from './agentCatalog';
import { useAgents } from './AgentsProvider';
import { attachmentByteLimit } from './chatAttachments';
import { ChatComposer } from './ChatComposer';
import type { ComposerDictation } from './composerDictation';
import { useAppTranslation } from './i18n';
import { ModelPicker } from './ModelPicker';
import type { ModelFavorites } from './ModelPicker';
import { defaultAgentModelIds } from './modelSelection';
import { linkedModelMissing, linkedPromptModelIssue, unavailableLinkedModel, useLaunchPrompt, useModelPickerSelection } from './useModelLaunch';
import type { ModelLaunch } from './useModelLaunch';
import type { useVideoJobs } from './useVideoJobs';
import { videoMediaBytes } from './videoDraft';
import type { VideoDraft, VideoFrameFiles } from './videoDraft';
import type { FinishedVideoJob, PendingVideoJob } from './videoLibrary';
import { readVideoPreferences, videoOptionsForModel, writeVideoPreferences } from './videoPreferences';
import { VideoSettingsDialog } from './VideoSettingsDialog';
import './images.css';
import './videos.css';

const pollIntervalMs = 10_000;

function PendingVideo({ gateway, job, ready, finish }: {
  gateway: Gateway; job: PendingVideoJob; ready: boolean; finish: (job: FinishedVideoJob) => Promise<void>;
}) {
  const { t } = useAppTranslation();
  const [notice, setNotice] = useState('');
  const [waitingForAction, setWaitingForAction] = useState(false);
  const [checkCount, setCheckCount] = useState(0);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      let result: VideoStatus | undefined;
      try {
        result = await gateway.getVideoStatus(job.operation, AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]));
        if (controller.signal.aborted) return;
        setNotice('');
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof GatewayError && error.httpStatus === 404) {
          result = { status: 'error', error: 'This video job is no longer available.' };
        } else setNotice('Could not check video status. Retrying…');
      }
      if (result && result.status !== 'pending') {
        const { id, model, prompt, startedAt } = job;
        await finish({ id, model, prompt, startedAt, ...result });
        return;
      }
      if (result?.waitingForAction) {
        setWaitingForAction(true);
        return;
      }
      // Wait until the previous request has settled before scheduling another.
      timer = setTimeout(() => { void poll(); }, result?.pollAfterMs ?? pollIntervalMs);
    }
    const remaining = job.startedAt + (job.pollAfterMs ?? 0) - Date.now();
    if (remaining > 0) timer = setTimeout(() => { void poll(); }, remaining);
    else void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [gateway, job, ready, finish, checkCount]);

  return <>
    {!waitingForAction && <div className="video-preview image-shimmer" aria-hidden="true" />}
    <p role="status">{t(!ready ? 'Waiting for the gateway…' : waitingForAction ? 'Continue the job in, then check its status.' : notice || 'Generating video…')}</p>
    {waitingForAction && <button type="button" disabled={!ready} onClick={() => {
      setWaitingForAction(false);
      setCheckCount(count => count + 1);
    }}>{t('Check status')}</button>}
  </>;
}

function VideoPlayer({ video }: { video: VideoAsset }) {
  const { t } = useAppTranslation();
  const [objectUrl, setObjectUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (video.type !== 'file') return;
    const url = URL.createObjectURL(video.blob);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [video]);
  const src = video.type === 'url' ? video.url : objectUrl;
  return <>
    {src && <video className="video-preview" controls playsInline preload="metadata" src={src} aria-label={t('Generated video')}
      onError={() => setFailed(true)} />}
    {failed && <p role="alert">{t('Could not play this video.')}</p>}
  </>;
}

export default function VideosView({ gateway, scope, library, toolbar, menuContainer, catalog, loading: loadingModels, ready, status, dictation, launch, showVoiceModels, favorites }: {
  gateway: Gateway; scope?: string; library: ReturnType<typeof useVideoJobs>; toolbar: HTMLDivElement | null; menuContainer: HTMLDivElement | null;
  catalog?: readonly CatalogModel[]; loading: boolean; ready: boolean; status?: string; dictation: ComposerDictation; launch?: ModelLaunch;
  showVoiceModels: boolean; favorites: ModelFavorites;
}) {
  const { t } = useAppTranslation();
  const agent = assignedAgent(useAgents(), 'video');
  const heading = useId();
  const [draft, setDraft] = useState<VideoDraft>({ prompt: '', attachments: [] });
  const [frames, setFrames] = useState<VideoFrameFiles>({});
  const [settings, setSettings] = useState(() => readVideoPreferences(scope));
  const [showSettings, setShowSettings] = useState(false);
  const { models, selected, setSelectedIds } = useModelPickerSelection(catalog?.filter(({ type }) => type === 'video') ?? [],
    false, showVoiceModels, defaultAgentModelIds(agent), launch);
  const model = selected[0];
  const mediaTooLarge = videoMediaBytes(draft.attachments, frames) > attachmentByteLimit;
  const canSend = ready && !status && !!model && !library.loading && !mediaTooLarge;

  async function generate(value = draft.prompt) {
    const text = value.trim();
    if (!canSend || !text || !model) return;
    const { attachments } = draft;
    const request = { ...videoOptionsForModel(model.provider, settings), model: model.id, prompt: text };
    if (await library.start(request, attachments, frames, settings.maxVideosPerCall)) {
      setDraft(current => current.prompt.trim() === text && current.attachments === attachments ? { prompt: '', attachments: [] } : current);
      setFrames(current => current === frames ? {} : current);
    }
  }

  const launchBlocked = linkedPromptModelIssue(launch, selected) || (draft.attachments.length > 0 || frames.first_frame || frames.last_frame
    ? 'The linked prompt was not run automatically because the video draft has media inputs.' : undefined);
  const launchNotice = useLaunchPrompt(launch, ready && !status && !!catalog && !library.loading && !library.busy && !showSettings,
    text => { keepPrompt(text); void generate(text); }, launchBlocked, keepPrompt);
  const modelNotice = launchNotice || (linkedModelMissing(launch, models) ? unavailableLinkedModel : '');
  function keepPrompt(text: string) { setDraft(current => current.prompt.trim() ? current : { ...current, prompt: text }); }

  return <main className="catalog-main videos-main" aria-labelledby={heading}>
    {toolbar && createPortal(<ModelPicker providerType="video" models={models} selected={selected} multiple={false} loading={loadingModels}
      disabled={library.busy} onChange={setSelectedIds} favorites={favorites} />, toolbar)}
    <div className="images-content">
      <h1 id={heading}>{t('Videos')}</h1>
      <ChatComposer busy={library.busy} canSend={canSend} dictation={dictation} menuContainer={menuContainer}
        video={{ draft, onChange: setDraft, onSettings: () => setShowSettings(true), onSend: () => { void generate(); } }} />
      {status && <p className="chat-attachment-notice" role="status">{status}</p>}
      {ready && !status && modelNotice && <p className="chat-attachment-notice" role="status">{t(modelNotice)}</p>}
      {ready && !status && !models.length && <p className="chat-attachment-notice" role="status">{t('No video models are available.')}</p>}
      {mediaTooLarge && <p className="chat-attachment-notice" role="alert">{t('Add up to 10 MB of files per message.')}</p>}
      {library.startError && <p className="chat-attachment-notice" role="alert">{t(library.startError)}{library.partialStart && <>
        {' '}{t('Started {{started}} of {{total}} video jobs. Sending again starts the full batch.', library.partialStart)}
      </>}</p>}
      <section className="images-library" aria-label={t('My videos')}>
        {library.loading && <p role="status">{t('Loading videos…')}</p>}
        {library.storageError && <p className="chat-attachment-notice" role="alert">{t(library.storageError)}</p>}
        {(library.busy || library.jobs.length > 0) && <ul className="videos-grid">
          {library.busy && <li className="video-tile"><div className="video-preview image-shimmer" aria-hidden="true" />
            <p role="status">{t('Starting video generation…')}</p></li>}
          {library.jobs.map(job => <li className="video-tile" key={job.id}>
            {job.status === 'pending' ? <PendingVideo gateway={gateway} job={job} ready={ready} finish={library.finish} />
              : job.status === 'completed' ? job.videos.map((video, index) => <VideoPlayer video={video} key={index} />)
                : <p role="alert">{t(job.error)}</p>}
            <p className="video-tile-prompt">{job.prompt}</p>
          </li>)}
        </ul>}
      </section>
    </div>
    {showSettings && <VideoSettingsDialog model={model} initial={settings} frameFiles={frames}
      onSave={(next, frames) => { setSettings(next); writeVideoPreferences(scope, next); setFrames(frames); }}
      onClose={() => setShowSettings(false)} />}
  </main>;
}
