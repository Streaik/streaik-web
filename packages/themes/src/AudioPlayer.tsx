import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ComponentPropsWithRef, ComponentType } from 'react';
import type { ButtonProps, IconName, SelectProps } from './contract';

export type AudioPlayerProps = Omit<ComponentPropsWithRef<'audio'>, 'controls' | 'translate'> & {
  'aria-label': string;
  translate?: (key: string) => string;
};

type PlayerControls = {
  Button: ComponentType<ButtonProps>;
  Icon: ComponentType<{ name: IconName; size?: number }>;
  Select: ComponentType<SelectProps>;
};

const rates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const rateOptions = rates.map(rate => ({ value: String(rate), label: `${rate}×` }));
const mediaEvents = ['loadstart', 'emptied', 'loadedmetadata', 'durationchange', 'progress', 'canplay', 'play', 'pause',
  'ended', 'seeking', 'seeked', 'timeupdate', 'volumechange', 'ratechange', 'error'] as const;

let capabilities: { themed: boolean; volume: boolean; speed: boolean } | undefined;
function audioCapabilities() {
  if (capabilities) return capabilities;
  // Probe without a source so detecting restricted setters never affects audible playback.
  const audio = document.createElement('audio');
  const range = document.createElement('input');
  range.type = 'range';
  const themed = typeof audio.play === 'function' && typeof audio.pause === 'function' && !!audio.seekable && range.type === 'range';
  let volume = false, speed = false;
  try { audio.volume = .5; volume = audio.volume === .5; } catch { /* Device controls the volume. */ }
  try { audio.playbackRate = 1.5; speed = audio.playbackRate === 1.5; } catch { /* Fixed playback speed. */ }
  return capabilities = { themed, volume, speed };
}

function mediaState(audio: HTMLAudioElement) {
  const ranges = audio.seekable;
  const start = ranges?.length ? ranges.start(0) : 0;
  const end = ranges?.length ? ranges.end(ranges.length - 1) : 0;
  return {
    playing: !audio.paused && !audio.ended, failed: !!audio.error, elapsed: audio.currentTime,
    duration: Number.isFinite(audio.duration) ? audio.duration : undefined,
    start, end: Number.isFinite(end) && end > start ? end : start,
    volume: audio.muted ? 0 : audio.volume, rate: audio.playbackRate,
    source: audio.getAttribute('src'),
  };
}

function time(seconds: number) {
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${hours ? `${hours}:${pad(minutes)}` : minutes}:${pad(whole % 60)}`;
}

// A stream may have a moving window or discontinuous seekable ranges.
function seekTo(audio: HTMLAudioElement, target: number) {
  const ranges = audio.seekable;
  let nearest: number | undefined;
  for (let i = 0; i < ranges.length; i++) {
    const position = Math.max(ranges.start(i), Math.min(target, ranges.end(i)));
    if (nearest === undefined || Math.abs(position - target) < Math.abs(nearest - target)) nearest = position;
  }
  if (nearest !== undefined && Number.isFinite(nearest)) audio.currentTime = nearest;
}

export function AudioPlayerView({ ref, hidden, className = '', translate = key => key, themed, ui: { Button, Icon, Select }, ...props }:
  AudioPlayerProps & { themed: boolean; ui: PlayerControls }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [media, setMedia] = useState<ReturnType<typeof mediaState>>();
  const [supported, setSupported] = useState<typeof capabilities>();
  const [rejectedSource, setRejectedSource] = useState<string | null>();
  useImperativeHandle(ref, () => audio.current!, []);

  useEffect(() => {
    const node = audio.current!;
    const update = () => setMedia(mediaState(node));
    for (const event of mediaEvents) node.addEventListener(event, update);
    update();
    setSupported(audioCapabilities());
    return () => { for (const event of mediaEvents) node.removeEventListener(event, update); };
  }, []);

  const enhanced = themed && supported?.themed && media && !media.failed && rejectedSource !== media.source;
  async function toggle() {
    const node = audio.current!;
    if (!node.paused && !node.ended) { node.pause(); return; }
    const source = node.getAttribute('src');
    try { await node.play(); }
    catch (error) {
      // Loading a new source or pausing can interrupt a pending play request.
      if (node.getAttribute('src') === source && !(error instanceof DOMException && error.name === 'AbortError')) {
        setRejectedSource(source);
      }
    }
  }

  function change(update: (node: HTMLAudioElement) => void) {
    const node = audio.current!;
    try { update(node); } catch { /* The browser may reject a seek or setting that is no longer available. */ }
    setMedia(mediaState(node));
  }

  const label = props['aria-label'];
  return <div className={`ui-audio-player ${className}`} hidden={hidden}>
    <audio {...props} ref={audio} controls={!enhanced} hidden={!!enhanced} />
    {enhanced && !hidden && <div className="ui-audio-controls" role="group" aria-label={label}>
      <div className="ui-audio-transport">
        <Button className="ui-audio-toggle" variant="subtle" aria-label={translate(media.playing ? 'Pause' : 'Play')}
          onClick={() => { void toggle(); }}><Icon name={media.playing ? 'pause' : 'play'} size={16} /></Button>
        <input type="range" aria-label={translate('Seek')} aria-valuetext={time(media.elapsed)}
          min={media.start} max={media.end} step="any" value={Math.max(media.start, Math.min(media.elapsed, media.end))}
          disabled={media.end <= media.start} onChange={event => {
            const target = event.currentTarget.valueAsNumber;
            change(node => seekTo(node, target));
          }} />
        <span className="ui-audio-time">{time(media.elapsed)} / {media.duration === undefined ? '—' : time(media.duration)}</span>
      </div>
      {(supported.volume || supported.speed) && <div className="ui-audio-options">
        {supported.volume && <label className="ui-audio-volume">
          <Icon name="audio" size={16} />
          <input type="range" aria-label={translate('Volume')} aria-valuetext={`${Math.round(media.volume * 100)}%`}
            min={0} max={1} step={.05} value={media.volume} onChange={event => {
              const volume = event.currentTarget.valueAsNumber;
              change(node => { node.volume = volume; if (volume > 0) node.muted = false; });
            }} />
        </label>}
        {supported.speed && <Select label={translate('Playback speed')} value={String(media.rate)}
          options={rates.includes(media.rate) ? rateOptions : [...rateOptions, { value: String(media.rate), label: `${media.rate}×` }]}
          onValueChange={value => change(node => { node.playbackRate = Number(value); })} />}
      </div>}
    </div>}
  </div>;
}
