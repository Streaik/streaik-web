import { createWorker, OEM } from 'tesseract.js';
import { fileEngineUrl } from './fileEngineUrls.ts';

type OcrWorker = Awaited<ReturnType<typeof createWorker>>;

// One worker per conversion session, reused for a composer batch and released on exit.
export function createImageOcr() {
  let worker: OcrWorker | undefined;
  let reportError: ((reason: unknown) => void) | undefined;
  let queue = Promise.resolve();
  async function terminate() {
    const current = worker;
    worker = undefined;
    if (current) await current.terminate();
  }
  async function recognize(file: Blob, signal: AbortSignal) {
    signal.throwIfAborted();
    let cancelled = false;
    let abort: () => void = () => {};
    try {
      return await new Promise<string>((resolve, reject) => {
        abort = () => { cancelled = true; reject(signal.reason); };
        signal.addEventListener('abort', abort, { once: true });
        reportError = reason => { cancelled = true; reject(new Error(String(reason))); };
        void (async () => {
          if (!worker) {
            const created = await createWorker(['eng', 'nld'], OEM.LSTM_ONLY, {
              workerPath: fileEngineUrl('ocr/worker.min.js'), workerBlobURL: false,
              corePath: fileEngineUrl('ocr/core'), langPath: fileEngineUrl('ocr/lang'),
              errorHandler: reason => { if (!cancelled) reportError?.(reason); },
            });
            if (cancelled) { await created.terminate(); return; }
            worker = created;
          }
          const { data } = await worker.recognize(file);
          resolve(data.text.trim());
        })().catch(reject);
      });
    } catch (error) {
      await terminate().catch(() => {});
      throw error;
    } finally {
      reportError = undefined;
      signal.removeEventListener('abort', abort);
    }
  }
  return {
    async close() { await queue; await terminate().catch(() => {}); },
    read(file: Blob, signal: AbortSignal) {
      const job = queue.then(() => recognize(file, signal));
      queue = job.then(() => {}, () => {});
      return job;
    },
  };
}
