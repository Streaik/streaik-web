import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { AudioPlayer, Button } from '@streaik/themes';
import { useAppTranslation } from './i18n';
import { maxWorldInlineBytes, worldKeys, worldMedia } from './worldActivity';
import type { WorldOutput } from './worldActivity';
import type { WorldRun } from './worldRun';

export const WorldRunContext = createContext<{
  live?: { run: WorldRun; phase: 'connecting' | 'active' | 'closing' };
  detail?: { id: string; message: string };
}>({});

const status = {
  connecting: 'Connecting to the world…', generating: 'Generating the world…', completed: 'World finished.',
  interrupted: 'The world was interrupted.', failed: 'Could not generate the world. Check your Google model access and try again.',
  unconfirmed: 'Google did not confirm that the world stopped. Generation may continue until the provider limit.',
} as const;

const issues = {
  setup: 'Could not start the Genie world. Check your Google model access and connection.',
  google: 'Google reported an error in this world.',
  transport: 'The live connection to Google was lost.',
  reconnection: 'Google requested a new connection. Start a new world to continue.',
} as const;

const controls = [
  ['↑', 'Look up', 'ArrowUp'], ['←', 'Look left', 'ArrowLeft'], ['↓', 'Look down', 'ArrowDown'], ['→', 'Look right', 'ArrowRight'],
  ['W', 'Move forward', 'KeyW'], ['A', 'Move left', 'KeyA'], ['S', 'Move backward', 'KeyS'], ['D', 'Move right', 'KeyD'],
] as const;

function mediaSource(media: { mimeType: string; data: string } | undefined) {
  if (typeof media?.data === 'string' && media.data.length <= maxWorldInlineBytes && /^[A-Za-z0-9+/]+={0,2}$/.test(media.data))
    return `data:${media.mimeType};base64,${media.data}`;
}

export function WorldPlayer({ id, output }: { id: string; output: WorldOutput }) {
  const { t } = useAppTranslation();
  const current = useContext(WorldRunContext);
  const live = current.live?.run.id === id ? current.live : undefined;
  const detail = current.detail?.id === id ? current.detail.message : undefined;
  const run = live?.run;
  const [ready, setReady] = useState(false);
  useEffect(() => () => run?.release(), [run]);
  const { audio, video } = useMemo(() => worldMedia(output), [output]);
  const audioSrc = useMemo(() => mediaSource(audio), [audio]);
  const videoSrc = useMemo(() => mediaSource(video), [video]);
  const { outcome, issue, stopUnconfirmed } = output.structuredContent.world;
  const issueText = issue && Object.hasOwn(issues, issue) ? issues[issue] : undefined;
  const playing = live?.phase === 'active' && ready;

  return <div className="chat-world">
    {live ? <>
      <div className="chat-world-surface" role="group" tabIndex={0} aria-label={t('World keyboard controls')}
        onKeyDown={event => {
          if (!playing || event.target !== event.currentTarget || event.altKey || event.metaKey || event.ctrlKey ||
            !Object.hasOwn(worldKeys, event.code)) return;
          event.preventDefault();
          if (!event.repeat) run?.key('key_down', worldKeys[event.code as keyof typeof worldKeys]);
        }} onKeyUp={event => {
          if (event.target !== event.currentTarget || !Object.hasOwn(worldKeys, event.code)) return;
          event.preventDefault();
          run?.key('key_up', worldKeys[event.code as keyof typeof worldKeys]);
        }} onBlur={() => run?.release()}>
        <video ref={run?.setVideo} autoPlay playsInline muted controls aria-label={t('Live generated world')}
          onLoadedData={() => setReady(true)} />
      </div>
      {(live.phase !== 'active' || !ready) && <p role="status">{t(live.phase === 'closing' ? 'Stopping the world…' : status[outcome])}</p>}
      <div className="chat-world-controls" role="group" aria-label={t('World movement and camera controls')}>
        {controls.map(([symbol, label, code]) => <Button key={code} type="button" variant="subtle" disabled={!playing}
          aria-label={t(label)} title={t(label)} onClick={() => run?.tap(worldKeys[code])}>{symbol}</Button>)}
      </div>
    </> : <>
      {videoSrc ? <video className="chat-world-replay" controls playsInline preload="metadata" src={videoSrc} aria-label={t('World recording')} />
        : audioSrc ? <AudioPlayer preload="metadata" src={audioSrc} aria-label={t('World audio recording')} translate={t} /> : null}
      {!videoSrc && <p>{t(audioSrc ? 'Only audio was saved for this world.' : 'No recording was saved for this world.')}</p>}
    </>}
    {issueText && <p role="alert">{t(issueText)}{detail && <> {detail}</>}</p>}
    {!live && (outcome !== 'failed' || !issueText) &&
      <p role="status">{t(outcome === 'connecting' || outcome === 'generating' ? status.interrupted : status[outcome])}</p>}
    {!live && stopUnconfirmed === true && <p role="status">{t(status.unconfirmed)}</p>}
  </div>;
}
