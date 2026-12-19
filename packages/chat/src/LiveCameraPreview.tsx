import { useEffect, useRef } from 'react';
import { useAppTranslation } from './i18n';
import { stopTracks } from './microphone';

export function LiveCameraPreview({ frame, attach, failed }: {
  frame?: (video: HTMLVideoElement) => Promise<void>; attach?: (track: MediaStreamTrack | null) => Promise<void>; failed: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const onFailure = useRef(failed);
  onFailure.current = failed;
  const { t } = useAppTranslation();
  useEffect(() => {
    const node = video.current!;
    let disposed = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let sending = false;
    let attached = false;
    const fail = () => { if (!disposed) onFailure.current(); };
    void (async () => {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      if (disposed) { stopTracks(stream); return; }
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('No camera was found.');
      track.addEventListener('ended', fail, { once: true });
      node.srcObject = stream;
      await node.play();
      if (disposed) return;
      if (attach) {
        attached = true;
        await attach(track);
        if (track.readyState === 'ended') fail();
        return;
      }
      if (!frame) return;
      const sample = () => {
        if (disposed || sending) return;
        sending = true;
        void frame(node).catch(fail).finally(() => { sending = false; });
      };
      sample();
      timer = setInterval(sample, 250);
    })().catch(fail);
    const release = () => {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      if (stream) stopTracks(stream);
      if (attached && attach) void attach(null).catch(() => {});
      node.pause(); node.srcObject = null;
    };
    window.addEventListener('pagehide', release);
    return () => { window.removeEventListener('pagehide', release); release(); };
  }, [frame, attach]);
  return <video ref={video} muted playsInline aria-label={t('Live camera preview')} width={160} height={120}
    style={{ display: 'block', marginInlineStart: 'auto', maxWidth: '100%', objectFit: 'contain', borderRadius: '0.5rem' }} />;
}
