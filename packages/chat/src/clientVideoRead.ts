import { localVideoSource } from '@streaik/gateway';
import type { ChatMessage } from '@streaik/gateway';

const inlineLimit = 16 * 1024 * 1024;
const longRead = 'The read exceeds the inline media budget. Request a shorter interval, lower frame rate, or smaller frames.';
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function inlineSize(output: unknown) {
  const read = object(output);
  const audio = object(read?.audio)?.audio_url;
  return (typeof audio === 'string' ? audio.length : 0) + (Array.isArray(read?.frames) ? read.frames.reduce((size, frame) => {
    const image = object(frame)?.image_url;
    return size + (typeof image === 'string' ? image.length : 0);
  }, 0) : 0);
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Unable to encode media.'));
    reader.readAsDataURL(blob);
  });
}

function wav(samples: Int16Array, rate: number) {
  const buffer = new ArrayBuffer(44 + samples.byteLength);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  for (const [offset, text] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']] as const)
    for (let index = 0; index < text.length; index++) bytes[offset + index] = text.charCodeAt(index);
  view.setUint32(4, buffer.byteLength - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, samples.byteLength, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i], true);
  return new Blob([buffer], { type: 'audio/wav' });
}

export async function readClientVideo(messages: readonly ChatMessage[], call: Record<string, unknown> & { video_id: string }, signal: AbortSignal) {
  try {
    const source = await localVideoSource(messages, call.video_id, signal);
    if (!source) return 'The local video is unavailable. Attach it again to continue.';
    const { Input, BlobSource, ALL_FORMATS, CanvasSink, AudioBufferSink } = await import('mediabunny');
    const media = new Input({ source: new BlobSource(source), formats: ALL_FORMATS });
    try {
      const video = await media.getPrimaryVideoTrack();
      if (!video) return 'No video track is available.';
      const audio = await media.getPrimaryAudioTrack();
      const origin = await media.getFirstTimestamp();
      const duration = await video.computeDuration() - origin;
      const width = await video.getDisplayWidth(), height = await video.getDisplayHeight();
      signal.throwIfAborted();
      if (call.type === 'video_metadata_call') {
        const { averagePacketRate } = await video.computePacketStats(512);
        return duration > 0 && Number.isFinite(duration) && averagePacketRate > 0 && Number.isFinite(averagePacketRate)
          ? { duration_seconds: duration, width, height, source_fps: averagePacketRate, has_audio: !!audio }
          : 'Video metadata is unavailable.';
      }
      const start = number(call.start_seconds), end = Math.min(number(call.end_seconds) ?? -1, duration);
      if (start === undefined || start < 0 || !(end > start)) return 'Choose a nonempty interval within the source video.';
      const wantsFrames = Array.isArray(call.modalities) && call.modalities.includes('frames');
      const wantsAudio = Array.isArray(call.modalities) && call.modalities.includes('audio');
      let budget = inlineLimit;
      for (const message of messages) for (const part of message.parts)
        if (part.type === 'dynamic-tool' && part.toolName === 'video_read_call' && part.state === 'output-available') budget -= inlineSize(part.output);
      if (budget <= 0) return 'The conversation has reached its inline media budget. Start a new request with a shorter interval.';
      const frames: { timestamp_seconds: number; image_url: string }[] = [];
      if (wantsFrames) {
        const settings = object(call.frames), crop = object(settings?.crop), size = object(settings?.size);
        const fps = number(settings?.fps) ?? 0;
        const x = crop ? number(crop.x) ?? -1 : 0, y = crop ? number(crop.y) ?? -1 : 0;
        const w = crop ? number(crop.width) ?? 0 : width, h = crop ? number(crop.height) ?? 0 : height;
        const destWidth = size ? number(size.width) ?? 0 : w, destHeight = size ? number(size.height) ?? 0 : h;
        const count = Math.ceil((end - start) * fps);
        if (!Number.isSafeInteger(count) || count > 120 || width * height > 16_777_216 || destWidth * destHeight > 4_194_304) return longRead;
        if (count <= 0 || ![x, y, w, h, destWidth, destHeight].every(Number.isInteger) || x < 0 || y < 0 ||
            Math.min(w, h, destWidth, destHeight) <= 0 || x + w > width || y + h > height) return 'Choose valid frame sampling and crop settings.';
        if (!await video.canDecode()) return 'The browser cannot decode this video track.';
        const timestamps = Array.from({ length: count }, (_, i) => start + i / fps).filter(timestamp => timestamp < end);
        const canvas = document.createElement('canvas');
        canvas.width = destWidth; canvas.height = destHeight;
        const context = canvas.getContext('2d');
        if (!context) return 'Frame encoding is unavailable.';
        let index = 0;
        for await (const frame of new CanvasSink(video, { poolSize: 1 }).canvasesAtTimestamps(timestamps.map(time => time + origin))) {
          signal.throwIfAborted();
          if (!frame) return 'No frame is available at a requested timestamp.';
          context.drawImage(frame.canvas, x, y, w, h, 0, 0, destWidth, destHeight);
          const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg'));
          if (!blob) return 'Frame encoding is unavailable.';
          if (Math.ceil(blob.size / 3) * 4 + 32 > budget) return longRead;
          const image_url = await dataUrl(blob);
          budget -= image_url.length;
          frames.push({ timestamp_seconds: timestamps[index++], image_url });
        }
        if (frames.length !== timestamps.length) return 'Some requested frames are unavailable.';
      }
      let soundtrack: { start_seconds: number; audio_url: string } | undefined;
      if (wantsAudio && audio) {
        if (end - start < 0.0125) return 'Request at least 12.5 milliseconds of audio.';
        if (!await audio.canDecode()) return 'The browser cannot decode this audio track.';
        const rate = await audio.getSampleRate(), count = Math.floor((end - start) * rate);
        if (!Number.isSafeInteger(count) || count < 1 || Math.ceil((44 + count * 2) / 3) * 4 + 32 > budget) return longRead;
        const samples = new Int16Array(count);
        for await (const chunk of new AudioBufferSink(audio).buffers(origin + start, origin + end)) {
          signal.throwIfAborted();
          const { buffer } = chunk;
          if (buffer.sampleRate !== rate || buffer.numberOfChannels < 1) return 'The audio format changed within the requested interval.';
          const offset = Math.round((chunk.timestamp - (origin + start)) * rate);
          const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
          for (let i = Math.max(0, -offset); i < Math.min(buffer.length, count - offset); i++) {
            const sample = channels.reduce((sum, channel) => sum + channel[i], 0) / channels.length;
            samples[offset + i] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
          }
        }
        soundtrack = { start_seconds: start, audio_url: await dataUrl(wav(samples, rate)) };
      }
      return frames.length || soundtrack ? { ...(frames.length && { frames }), ...(soundtrack && { audio: soundtrack }) }
        : 'No requested media is available for this interval.';
    } finally { media.dispose(); }
  } catch {
    signal.throwIfAborted();
    return 'The local video could not be read with the available codecs.';
  }
}
