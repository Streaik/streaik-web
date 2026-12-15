import { decodeVoiceAudio } from './socketVoiceAudio';

/** Account for each output using the render clock, not the amount of audio received. */
export function omnioPlayback(context: AudioContext, rate: number, report: (index: number, seconds: number, done: boolean) => void) {
  type Chunk = { source: AudioBufferSourceNode; gain: GainNode; start: number; end: number };
  type Output = { buffers: Float32Array[]; chunks: Set<Chunk>; played: number; reported: number; ended: boolean; cancelled: boolean };
  const outputs = new Map<number, Output>();
  let active: number | undefined, cursor = 0, queued = 0, closed = false, paused = false;

  function position(index: number, output: Output, done: boolean) {
    const now = context.currentTime;
    let played = output.played;
    for (const { start, end } of output.chunks) played += Math.max(0, Math.min(now, end) - start);
    if (done || played > output.reported) {
      output.reported = played;
      report(index, played, done);
    }
  }

  function pump() {
    if (closed || paused) return;
    for (const [index, output] of outputs) {
      if (output.cancelled || active !== undefined && index !== active) continue;
      active = index;
      for (const samples of output.buffers.splice(0)) {
        const buffer = context.createBuffer(1, samples.length, rate);
        buffer.getChannelData(0).set(samples);
        const source = context.createBufferSource(), gain = context.createGain();
        source.buffer = buffer;
        source.connect(gain).connect(context.destination);
        const start = Math.max(cursor, context.currentTime);
        const chunk = { source, gain, start, end: start + buffer.duration };
        output.chunks.add(chunk);
        cursor = chunk.end;
        source.onended = () => {
          source.disconnect(); gain.disconnect();
          if (!output.chunks.delete(chunk)) return;
          const duration = chunk.end - start;
          output.played += duration; queued -= duration;
          if (output.cancelled && !output.chunks.size) finish(index, output);
          else pump();
        };
        source.start(start);
      }
      if (!output.ended || output.chunks.size) return;
      finish(index, output, false);
    }
  }

  function finish(index: number, output: Output, next = true) {
    outputs.delete(index);
    if (active === index) { active = undefined; cursor = 0; }
    position(index, output, true);
    if (next) pump();
  }

  function cancel(index: number) {
    const output = outputs.get(index);
    if (!output || output.cancelled) return;
    output.cancelled = true;
    for (const buffer of output.buffers.splice(0)) queued -= buffer.length / rate;
    const now = context.currentTime;
    for (const chunk of output.chunks) {
      const { source, gain, start, end } = chunk;
      if (start >= now) {
        output.chunks.delete(chunk); queued -= end - start;
        source.onended = null;
        source.stop(); source.disconnect(); gain.disconnect();
      } else if (end > now) {
        chunk.end = Math.min(end, now + 0.02);
        queued -= end - chunk.end;
        gain.gain.setValueAtTime(1, now);
        gain.gain.linearRampToValueAtTime(0, chunk.end);
        source.stop(chunk.end);
      }
    }
    if (!output.chunks.size) finish(index, output);
  }

  const timer = setInterval(() => {
    if (active !== undefined) {
      const output = outputs.get(active);
      if (output && !output.cancelled) position(active, output, false);
    }
  }, 250);

  return {
    start(index: number) {
      if (outputs.size >= 64) throw new Error('Too many queued Omnio outputs.');
      outputs.set(index, { buffers: [], chunks: new Set(), played: 0, reported: 0, ended: false, cancelled: false });
    },
    audio(index: number, audio: string) {
      const output = outputs.get(index);
      if (!output || output.ended || output.cancelled || !audio) return;
      const samples = decodeVoiceAudio(audio, { type: 'audio/pcm', rate });
      if ((queued += samples.length / rate) > 15) throw new Error('Omnio playback could not keep up.');
      if (samples.length) output.buffers.push(samples);
      pump();
    },
    end(index: number) {
      const output = outputs.get(index);
      if (output) { output.ended = true; pump(); }
    },
    cancel,
    stop() {
      // Don't start another queued output while stopping. Report final playback before sending stop.
      paused = true;
      for (const index of outputs.keys()) cancel(index);
    },
    get idle() { return outputs.size === 0; },
    close() {
      closed = true;
      clearInterval(timer);
      for (const { chunks } of outputs.values()) for (const { source, gain } of chunks) {
        source.onended = null; source.stop(); source.disconnect(); gain.disconnect();
      }
      outputs.clear();
    },
  };
}
