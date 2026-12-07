import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import { fileEngineUrl } from './fileEngineUrls.ts';
import type { ExtractedFileText } from './fileText.ts';

export async function readPdfText(blob: Blob, maxChars: number, maxPages: number, signal: AbortSignal): Promise<ExtractedFileText> {
  const data = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  GlobalWorkerOptions.workerSrc = fileEngineUrl('pdf/pdf.worker.min.mjs');
  const task = getDocument({ data, cMapUrl: fileEngineUrl('pdf/cmaps/'), cMapPacked: true,
    standardFontDataUrl: fileEngineUrl('pdf/standard_fonts/'), wasmUrl: fileEngineUrl('pdf/wasm/'),
    isEvalSupported: false, enableXfa: false });
  // Destroying the loading task also cancels any in-flight requests to its worker.
  let destruction: Promise<void> | undefined;
  const destroy = () => destruction ??= task.destroy().catch(() => {});
  const abort = () => { void destroy(); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const pdf = await task.promise;
    const text: string[] = [];
    let length = 0;
    const pages = Math.min(pdf.numPages, maxPages);
    for (let pageNumber = 1; pageNumber <= pages; pageNumber++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(pageNumber);
      try {
        const { items } = await page.getTextContent();
        const value = items.flatMap(item => 'str' in item ? [item.str, item.hasEOL ? '\n' : ''] : []).join('')
          .replace(/ +\n/g, '\n').trim();
        if (value) {
          text.push(value);
          length += value.length + (text.length > 1 ? 2 : 0);
          if (length > maxChars) return { text: text.join('\n\n').slice(0, maxChars), truncated: true };
        }
      } finally { page.cleanup(); }
    }
    return { text: text.join('\n\n'), truncated: pages < pdf.numPages };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    await destroy();
  }
}
