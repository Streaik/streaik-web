import { GatewayError } from '@streaik/gateway';
import type { BreadTranscriptionCredential, Transcript } from '@streaik/gateway';
import type { TranscriptionTurns } from './chatTranscriptionTurns.ts';
import type { capturePcm } from './liveTranscription.ts';

const rate = 16000, samplesPerMs = rate / 1000;
const bufferLimit = 3_000_000; // samples (6 MB of mono PCM16)
const textLimit = 2_000_000;
const socketError = () => new GatewayError('BreadTTS microphone transcription disconnected or failed.');
type Packet = Record<string, unknown>;
type Update = (result: Transcript, partial: string) => void;
type Frame = { start: number; end: number; bytes: ArrayBuffer };
const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const token = (value: unknown): value is string => typeof value === 'string' && /^rs_[!#$%&'*+.\w^`|~-]{1,4093}$/.test(value);
const readText = (value: unknown) => typeof value === 'string' && value.length <= textLimit ? value : '';
const join = (a: string, b: string) => a && b ? `${a} ${b}` : a || b;

/** One local sample clock across connections. BreadTTS times replayed PCM from mic_position. */
export class BreadTranscriptionState {
  frames: Frame[] = [];
  captured = 0;
  sent = 0;
  session?: string;
  resume?: { value: string; expires: number };
  ready = false;
  terminal = false;
  private offset = 0;
  private upstreamBase = 0;
  private upstreamLimit = 0;
  private sessionSeen = false;
  private confirmed = 0;
  private seq = -1;
  private text = '';
  private pending = '';
  private pendingTurn?: number;
  private segments: Transcript['segments'] = [];

  constructor(private update: Update, private turns?: TranscriptionTurns) {}

  connect(resuming: boolean) {
    if (this.ready) this.upstreamLimit = this.offset + this.sent;
    this.ready = false;
    this.sessionSeen = false;
    this.seq = -1;
    this.sent = this.frames[0]?.start ?? this.captured;
    if (resuming) this.preview('');
  }

  capture(bytes: ArrayBuffer) {
    if (!bytes.byteLength) return;
    if (bytes.byteLength % 2 || bytes.byteLength > 3200) throw socketError();
    const start = this.captured;
    this.captured += bytes.byteLength / 2;
    if (this.captured - (this.frames[0]?.start ?? start) > bufferLimit)
      throw new GatewayError('BreadTTS has not confirmed enough microphone audio to continue safely.');
    this.frames.push({ start, end: this.captured, bytes });
  }

  private preview(partial: string) {
    if (this.turns) this.turns.preview(join(this.pending, partial));
    else this.update({ text: this.text, segments: this.segments.slice() }, partial);
  }

  receive(event: Packet, resuming: boolean, finalizing: boolean): 'done' | undefined {
    if (event.type === 'closing' || event.type === 'error' && !['engine_unavailable', 'bad_config', 'bad_audio', 'bad_message'].includes(String(event.code))) {
      this.terminal = true;
      throw new GatewayError('BreadTTS ended the microphone session.');
    }
    if (event.type === 'session') {
      const id = typeof event.session_id === 'string' && /^sess_[\w-]{1,250}$/.test(event.session_id) ? event.session_id : undefined;
      if (!id || resuming && id !== this.session) throw socketError();
      this.session = id;
      this.sessionSeen = true;
      return;
    }
    if (event.type === 'ready') {
      if (this.ready || !this.sessionSeen || (event.resumed === true) !== resuming || !token(event.resume_token)) throw socketError();
      const position = resuming ? integer(event.mic_position) : 0;
      if (position === undefined || position < this.upstreamBase || position > this.upstreamLimit) throw socketError();
      this.upstreamBase = position;
      this.offset = position - this.sent;
      this.ready = true;
    }
    if (!this.ready) return;
    const seq = integer(event.seq);
    if (seq !== undefined && seq <= this.seq) return;
    if (seq !== undefined) this.seq = seq;
    if ((event.type === 'ready' || event.type === 'resume_token') && token(event.resume_token))
      this.resume = { value: event.resume_token, expires: Date.now() + 300_000 };
    if (event.type === 'partial' && !finalizing) this.preview(readText(event.text).trim());
    if (event.type === 'speech_started' && resuming && this.pending && integer(event.turn_id) !== undefined)
      this.pendingTurn = integer(event.turn_id);
    if (event.type === 'final') {
      const from = integer(event.start_ms), to = integer(event.end_ms);
      if (from === undefined || to === undefined || from > to) throw socketError();
      const end = to * samplesPerMs - this.offset;
      if (end <= this.confirmed) return;
      if (end > this.sent + samplesPerMs) throw socketError();
      const start = Math.max(this.confirmed, from * samplesPerMs - this.offset);
      this.confirmed = Math.min(end, this.sent);
      while (this.frames[0] && this.frames[0].end <= this.confirmed) this.frames.shift();
      const head = this.frames[0];
      if (head && head.start < this.confirmed) this.frames[0] = { start: this.confirmed, end: head.end, bytes: head.bytes.slice((this.confirmed - head.start) * 2) };
      const next = readText(event.text).trim();
      if (next && this.turns) {
        this.pendingTurn = integer(event.turn_id);
        this.pending = join(this.pending, next);
      }
      else if (next) {
        this.text = join(this.text, next);
        if (this.segments.length >= 100_000) throw socketError();
        this.segments.push({ text: next, startSecond: start / rate, endSecond: end / rate });
      }
      if (this.pending.length > textLimit || this.text.length > textLimit) throw socketError();
      this.preview('');
    }
    if (event.type === 'speech_ended' && this.turns && this.pending && !finalizing
      && (this.pendingTurn === undefined || this.pendingTurn === integer(event.turn_id))) {
      const text = this.pending;
      this.pending = '';
      this.pendingTurn = undefined;
      this.preview('');
      this.turns.turn(text);
    }
    if (event.type === 'finalized' && finalizing) return 'done';
  }
}

type Capture = { signal: AbortSignal; stop: AbortSignal; ready: () => void; update: Update };

export async function runBreadTranscription(stream: MediaStream, credential: BreadTranscriptionCredential, language: string | undefined,
  events: Capture, turns: TranscriptionTurns | undefined, capture: typeof capturePcm) {
  const url = new URL(credential.url);
  url.searchParams.set('encoding', 'pcm_s16le');
  url.searchParams.set('sample_rate', String(rate));
  url.searchParams.set('output', 'json');
  const lang = language?.trim().toLowerCase();
  if (lang) {
    if (!['auto', 'en', 'prefer_en'].includes(lang)) throw new GatewayError('BreadTTS live language must be auto, en, or prefer_en.');
    url.searchParams.set('language', lang);
  }
  const state = new BreadTranscriptionState(events.update, turns);
  const lifetime = new AbortController();
  const signal = AbortSignal.any([events.signal, lifetime.signal]);
  let pcm: Awaited<ReturnType<typeof capturePcm>> | undefined;
  let captureStarted = false, flushed = false, drain: ReturnType<typeof setTimeout> | undefined;
  let pump = () => {};
  const stop = async () => {
    try {
      if (pcm) { await pcm.flush(); pcm.close(); pcm = undefined; }
      stream.getTracks().forEach(track => track.stop());
      flushed = true;
      pump();
    } catch (error) { lifetime.abort(error); }
  };
  events.stop.addEventListener('abort', onStop, { once: true });
  function onStop() {
    drain = setTimeout(() => lifetime.abort(new GatewayError('BreadTTS did not finalize the microphone session.')), 12_000);
    if (pcm || !captureStarted) void stop();
  }

  try {
    if (events.stop.aborted) onStop();
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const resuming = attempt > 0;
      const target = new URL(url);
      if (resuming) {
        if (!state.resume || state.resume.expires <= Date.now() || attempt > 3) throw socketError();
        target.searchParams.set('resume_token', state.resume.value);
      }
      state.connect(resuming);
      const socket = new WebSocket(target, resuming ? undefined : ['bread-stt', credential.secret]);
      const outcome = await new Promise<'resume' | 'done'>((resolve, reject) => {
        let finalizeSent = false;
        let retry: ReturnType<typeof setTimeout> | undefined;
        let startup: ReturnType<typeof setTimeout> | undefined = setTimeout(() => finish(undefined, socketError()), 20_000);
        function finish(value?: 'resume' | 'done', error?: unknown) {
          clearTimeout(retry);
          clearTimeout(startup);
          pump = () => {};
          signal.removeEventListener('abort', abort);
          socket.onmessage = socket.onclose = socket.onerror = null;
          socket.close();
          if (value) resolve(value); else reject(error ?? socketError());
        }
        function abort() { finish(undefined, signal.reason); }
        signal.addEventListener('abort', abort, { once: true });
        pump = () => {
          clearTimeout(retry);
          if (!state.ready || socket.readyState !== WebSocket.OPEN || signal.aborted) return;
          try {
            for (const frame of state.frames) {
              if (frame.end <= state.sent) continue;
              if (socket.bufferedAmount > 128_000) { retry = setTimeout(pump, 20); return; }
              socket.send(frame.bytes);
              state.sent = frame.end;
            }
            if (flushed && !finalizeSent) {
              finalizeSent = true;
              socket.send(JSON.stringify({ type: 'finalize', ack: true }));
            }
          } catch { finish(state.resume && !state.terminal ? 'resume' : undefined); }
        };
        socket.onclose = event => finish(!state.terminal && [1006, 4503].includes(event.code) && state.resume ? 'resume' : undefined);
        // Browsers report an error before the close event; the close code determines whether to resume.
        socket.onerror = () => {};
        socket.onmessage = ({ data }) => {
          if (signal.aborted) return;
          try {
            if (typeof data !== 'string' || data.length > 4_000_000) throw socketError();
            const event = JSON.parse(data) as Packet;
            if (turns && events.stop.aborted) return;
            if (state.receive(event, resuming, finalizeSent) === 'done') { finish('done'); return; }
            if (state.ready && startup !== undefined) { clearTimeout(startup); startup = undefined; }
            if (state.ready && !captureStarted && !flushed) {
              captureStarted = true;
              void capture(stream, rate, signal, AbortSignal.any([signal, AbortSignal.timeout(10_000)]), bytes => {
                try { state.capture(bytes); pump(); } catch (error) { lifetime.abort(error); }
              }).then(opened => {
                if (signal.aborted) { opened.close(); return; }
                pcm = opened;
                if (events.stop.aborted) void stop(); else events.ready();
              }).catch(error => lifetime.abort(error));
            }
            pump();
          } catch (error) { finish(undefined, error instanceof GatewayError ? error : socketError()); }
        };
      });
      if (outcome === 'done') return;
    }
  } finally {
    events.stop.removeEventListener('abort', onStop);
    clearTimeout(drain);
    lifetime.abort();
    pcm?.close();
  }
}
