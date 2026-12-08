import { asDataUrl } from './chatAttachments';
import type { WorldOutput } from './worldActivity';

const audioLimit = 768 * 1024;

function record(stream: MediaStream, kind: 'audio' | 'video', limit: number) {
  if (typeof MediaRecorder === 'undefined' || limit < 1024) return;
  const mimeType = [`${kind}/webm`, `${kind}/mp4`].find(type => MediaRecorder.isTypeSupported(type));
  if (!mimeType) return;
  try {
    const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000, videoBitsPerSecond: 480_000 });
    let chunks: Blob[] = [];
    let bytes = 0;
    const result = new Promise<Blob | undefined>(resolve => {
      recorder.ondataavailable = ({ data }) => {
        if (!data.size) return;
        bytes += data.size;
        if (bytes <= limit) chunks.push(data);
        else { chunks = []; if (recorder.state !== 'inactive') recorder.stop(); }
      };
      recorder.onerror = () => { chunks = []; bytes = limit + 1; resolve(undefined); };
      recorder.onstop = () => resolve(bytes <= limit && chunks.length ? new Blob(chunks, { type: mimeType }) : undefined);
    });
    recorder.start(500);
    return async () => {
      if (recorder.state !== 'inactive') recorder.stop();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try { return await Promise.race([result, new Promise<undefined>(resolve => { timeout = setTimeout(() => resolve(undefined), 1500); })]); }
      finally { clearTimeout(timeout); chunks = []; }
    };
  } catch { /* Recording is optional and must not affect the paid session. */ }
}

export function recordWorld(budget: number, id: string) {
  let audio: ReturnType<typeof record>;
  let video: ReturnType<typeof record>;
  const rawBudget = Math.floor(budget / 4) * 3;
  const reserved = Math.min(audioLimit, rawBudget);
  return {
    receive(stream: MediaStream) {
      const audioTracks = stream.getAudioTracks();
      const videoTracks = stream.getVideoTracks();
      if (!audioTracks.length || !audioTracks.some(track => track.readyState === 'live' && !track.muted)) return;
      audio ??= record(new MediaStream(audioTracks), 'audio', reserved);
      if (videoTracks.some(track => track.readyState === 'live' && !track.muted))
        video ??= record(new MediaStream([...videoTracks, ...audioTracks]), 'video', rawBudget - reserved);
    },
    async finish(): Promise<WorldOutput['content']> {
      const blobs = await Promise.allSettled([audio?.(), video?.()]);
      let remaining = budget;
      const content: WorldOutput['content'] = [];
      for (const [index, result] of blobs.entries()) {
        if (result.status !== 'fulfilled' || !result.value || Math.ceil(result.value.size / 3) * 4 > remaining) continue;
        const file = result.value;
        try {
          const data = (await asDataUrl(file, file.type)).split(',')[1];
          if (!data || data.length > remaining) continue;
          remaining -= data.length;
          if (index === 0) content.push({ type: 'audio', mimeType: file.type, data });
          else content.push({ type: 'resource', resource: { uri: `streaik://world/${id}/recording`, mimeType: file.type, blob: data } });
        } catch { /* A failed encoding must still preserve the action log. */ }
      }
      return content;
    },
  };
}
