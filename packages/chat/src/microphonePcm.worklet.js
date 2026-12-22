// Microphone WebSockets use little-endian mono PCM16.
class MicrophonePcm extends AudioWorkletProcessor {
  buffer;
  count = 0;
  stopped = false;

  constructor(options) {
    super();
    const samples = options?.processorOptions?.frameSamples ?? 1024;
    this.buffer = new DataView(new ArrayBuffer(samples * 2));
    this.port.onmessage = () => {
      this.stopped = true;
      if (this.count) this.emit();
      this.port.postMessage('flushed');
    };
  }

  emit() {
    const bytes = this.buffer.buffer.slice(0, this.count * 2);
    this.port.postMessage(bytes, [bytes]);
    this.count = 0;
  }

  process(inputs) {
    if (this.stopped) return false;
    for (const sample of inputs[0]?.[0] ?? []) {
      const value = Math.max(-1, Math.min(1, sample));
      this.buffer.setInt16(this.count++ * 2, value * (value < 0 ? 32768 : 32767), true);
      if (this.count * 2 === this.buffer.byteLength) this.emit();
    }
    return true;
  }
}

registerProcessor('streaik-microphone-pcm', MicrophonePcm);
