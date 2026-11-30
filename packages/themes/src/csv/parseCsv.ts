import Papa from 'papaparse';

export const maxCsvPreviewBytes = 4 * 1024 * 1024;
export const maxCsvPreviewRows = 5000;
export const maxCsvPreviewColumns = 100;

export function parseCsv(text: string) {
  if (text.length > maxCsvPreviewBytes || text.length > maxCsvPreviewBytes / 3
      && new TextEncoder().encode(text).length > maxCsvPreviewBytes) return { kind: 'limit' } as const;
  const parsed = Papa.parse<string[]>(text, {
    dynamicTyping: false,
    delimitersToGuess: [',', ';', '\t', '|'],
    skipEmptyLines: true,
    preview: maxCsvPreviewRows + 2, // Header plus one extra row to detect truncation.
  });
  if (parsed.errors.some(error => error.type === 'Quotes')) return { kind: 'invalid' } as const;
  const [header = [], ...rows] = parsed.data;
  const width = parsed.data.reduce((max, row) => Math.max(max, row.length), 0);
  if (!width) return { kind: 'empty' } as const;
  return {
    kind: 'table',
    header: Array.from({ length: Math.min(width, maxCsvPreviewColumns) }, (_, index) => header[index] ?? ''),
    rows: rows.slice(0, maxCsvPreviewRows).map(row => row.slice(0, maxCsvPreviewColumns)),
    truncated: parsed.meta.truncated || rows.length > maxCsvPreviewRows || width > maxCsvPreviewColumns,
  } as const;
}

export async function readCsvBlob(source: Blob) {
  const bytes = new Uint8Array(await source.arrayBuffer());
  // UTF-8 (with or without BOM) is the default. Spreadsheet exports may carry a UTF-16 BOM.
  const charset = bytes[0] === 0xFF && bytes[1] === 0xFE ? 'utf-16le'
    : bytes[0] === 0xFE && bytes[1] === 0xFF ? 'utf-16be' : 'utf-8';
  return new TextDecoder(charset, { fatal: true }).decode(bytes);
}
