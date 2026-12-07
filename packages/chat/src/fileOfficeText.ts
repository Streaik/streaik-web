import { withTextArchive } from './fileArchiveText.ts';
import type { TextArchive, TextArchiveBudget } from './fileArchiveText.ts';
import { documentMediaTypes } from './fileMediaTypes.ts';
import { createTextOutput } from './fileTextOutput.ts';

type Output = ReturnType<typeof createTextOutput>;

const transitional = 'http://schemas.openxmlformats.org/';
const strict = 'http://purl.oclc.org/ooxml/';
const word = 'wordprocessingml';
const spreadsheet = 'spreadsheetml';
const presentation = 'presentationml';
const drawing = 'drawingml';
const relationships = 'officeDocument/relationships';
const packageRelationships = `${transitional}package/2006/relationships`;

function officeNamespace(element: Element, format: string) {
  return element.namespaceURI === `${transitional}${format}/2006/main` || element.namespaceURI === `${strict}${format}/main`;
}

function root(document: Document, format: string, name: string) {
  const element = document.documentElement;
  if (element.localName !== name || !officeNamespace(element, format)) throw new Error('The file does not contain the expected Office document.');
  return element;
}

function child(element: Element, name: string) {
  for (const candidate of element.children) {
    if (candidate.localName === name && candidate.namespaceURI === element.namespaceURI) return candidate;
  }
}

async function xml(archive: TextArchive, path: string, signal: AbortSignal) {
  const read = archive.get(path);
  if (!read) throw new Error('The Office document is missing a required part.');
  const bytes = new Uint8Array(await (await read()).arrayBuffer());
  const utf16LE = bytes[0] === 0xff && bytes[1] === 0xfe;
  const utf16BE = bytes[0] === 0xfe && bytes[1] === 0xff;
  const source = new TextDecoder(utf16LE ? 'utf-16le' : utf16BE ? 'utf-16be' : 'utf-8', { fatal: true }).decode(bytes);
  signal.throwIfAborted();
  // Office parts do not require DTDs. Do not resolve entities beyond built-in XML escapes.
  if (/<!DOCTYPE/i.test(source)) throw new Error('The Office document contains an unsupported XML declaration.');
  const document = new DOMParser().parseFromString(source, 'application/xml');
  if (document.getElementsByTagNameNS('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror').length) {
    throw new Error('The Office document contains invalid XML.');
  }
  signal.throwIfAborted();
  return document;
}

async function relatedParts(archive: TextArchive, folder: string, name: string, kind: string, signal: AbortSignal) {
  const doc = await xml(archive, `${folder}/_rels/${name}.xml.rels`, signal);
  const paths = new Map<string, string>();
  const origin = 'https://office.invalid';
  for (const element of doc.getElementsByTagNameNS(packageRelationships, 'Relationship')) {
    const id = element.getAttribute('Id');
    const target = element.getAttribute('Target');
    if (!id || !target || !element.getAttribute('Type')?.endsWith(`/${kind}`) || element.getAttribute('TargetMode') === 'External') continue;
    // Resolve package-relative part names without fetching anything.
    try {
      const url = new URL(target, `${origin}/${folder}/`);
      if (url.origin === origin && !url.search && !url.hash) {
        const path = decodeURIComponent(url.pathname.slice(1));
        if (path.startsWith(`${folder}/${kind}s/`) && path.endsWith('.xml')) paths.set(id, path);
      }
    } catch { /* Ignore malformed relationships. */ }
  }
  return (element: Element) => paths.get(element.getAttributeNS(`${transitional}officeDocument/2006/relationships`, 'id')
    ?? element.getAttributeNS(`${strict}${relationships}`, 'id') ?? '');
}

async function readWord(archive: TextArchive, output: Output, signal: AbortSignal) {
  const doc = await xml(archive, 'word/document.xml', signal);
  const body = child(root(doc, word, 'document'), 'body');
  if (!body) throw new Error('The Word document has no body.');
  let first = true;
  for (const paragraph of body.getElementsByTagNameNS(body.namespaceURI, 'p')) {
    signal.throwIfAborted();
    const walker = doc.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT, { acceptNode(node) {
      const element = node as Element;
      // A text box may contain its own paragraphs; visit those separately.
      return element.namespaceURI === body.namespaceURI && ['p', 'del', 'moveFrom'].includes(element.localName)
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    } });
    const chunks: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node as Element;
      if (element.namespaceURI !== body.namespaceURI) continue;
      if (element.localName === 't') chunks.push(element.textContent ?? '');
      else if (element.localName === 'tab') chunks.push('\t');
      else if (element.localName === 'br' || element.localName === 'cr') chunks.push('\n');
    }
    const text = chunks.join('');
    if (!text.trim()) continue;
    if (!first) output.append('\n\n');
    output.append(text);
    first = false;
    if (!output.remaining && output.truncated) return;
  }
}

function richCellText(element: Element) {
  const chunks: string[] = [];
  for (const part of element.children) {
    if (part.namespaceURI !== element.namespaceURI) continue;
    if (part.localName === 't') chunks.push(part.textContent ?? '');
    if (part.localName === 'r') chunks.push(child(part, 't')?.textContent ?? '');
  }
  return chunks.join('');
}

function columnIndex(ref: string) {
  const letters = /^([A-Z]{1,3})[1-9][0-9]{0,6}$/.exec(ref)?.[1];
  if (!letters) throw new Error('The workbook contains an invalid cell reference.');
  let column = 0;
  for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
  if (column > 16_384) throw new Error('The workbook contains an invalid column.');
  return column - 1;
}

function csv(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

async function readWorkbook(archive: TextArchive, output: Output, signal: AbortSignal) {
  const workbook = root(await xml(archive, 'xl/workbook.xml', signal), spreadsheet, 'workbook');
  const sheets = child(workbook, 'sheets')?.getElementsByTagNameNS(workbook.namespaceURI, 'sheet');
  if (!sheets?.length) return;
  const part = await relatedParts(archive, 'xl', 'workbook', 'worksheet', signal);
  const strings = archive.has('xl/sharedStrings.xml')
    ? root(await xml(archive, 'xl/sharedStrings.xml', signal), spreadsheet, 'sst') : undefined;
  const shared = strings ? Array.from(strings.getElementsByTagNameNS(strings.namespaceURI, 'si'), richCellText) : [];
  let first = true;
  for (const sheet of sheets) {
    signal.throwIfAborted();
    const path = part(sheet);
    if (!path) continue; // The workbook may also contain chart sheets.
    const worksheet = root(await xml(archive, path, signal), spreadsheet, 'worksheet');
    const data = child(worksheet, 'sheetData');
    if (!data) continue;
    let started = false;
    for (const row of data.children) {
      signal.throwIfAborted();
      if (row.localName !== 'row' || row.namespaceURI !== data.namespaceURI) continue;
      let nextColumn = 0, lastWritten = -1;
      for (const cell of row.children) {
        if (cell.localName !== 'c' || cell.namespaceURI !== data.namespaceURI) continue;
        const reference = cell.getAttribute('r');
        const column = reference ? columnIndex(reference) : nextColumn;
        if (column >= 16_384) throw new Error('The workbook contains an invalid column.');
        nextColumn = column + 1;
        const type = cell.getAttribute('t');
        const inline = child(cell, 'is');
        const raw = child(cell, 'v')?.textContent ?? '';
        // Use stored values, including formula caches; do not calculate formulas or fetch links.
        const value = type === 's' ? (/^\d+$/.test(raw) ? shared[Number(raw)] ?? '' : '')
          : type === 'inlineStr' ? (inline ? richCellText(inline) : '')
            : type === 'b' ? (raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : '') : raw;
        if (!value || column <= lastWritten) continue;
        if (!started) {
          output.append(`${first ? '' : '\n\n'}--- Sheet: ${sheet.getAttribute('name') || 'Unnamed'} ---`);
          first = false;
          started = true;
        }
        if (lastWritten < 0) output.append('\n');
        output.append(','.repeat(column - Math.max(lastWritten, 0)));
        output.append(csv(value));
        if (!output.remaining && output.truncated) return;
        lastWritten = column;
      }
    }
  }
}

async function readPresentation(archive: TextArchive, output: Output, signal: AbortSignal) {
  const deck = root(await xml(archive, 'ppt/presentation.xml', signal), presentation, 'presentation');
  const slides = child(deck, 'sldIdLst')?.getElementsByTagNameNS(deck.namespaceURI, 'sldId');
  if (!slides?.length) return;
  const part = await relatedParts(archive, 'ppt', 'presentation', 'slide', signal);
  let index = 0, first = true;
  for (const slide of slides) {
    signal.throwIfAborted();
    index++;
    const path = part(slide);
    if (!path) continue;
    const page = root(await xml(archive, path, signal), presentation, 'sld');
    let started = false;
    for (const paragraph of page.getElementsByTagNameNS('*', 'p')) {
      if (!officeNamespace(paragraph, drawing)) continue;
      let text = '';
      for (const run of paragraph.children) {
        if (run.namespaceURI !== paragraph.namespaceURI) continue;
        if (run.localName === 'br') text += '\n';
        else if (run.localName === 'r' || run.localName === 'fld') text += child(run, 't')?.textContent ?? '';
      }
      if (!text.trim()) continue;
      if (!started) {
        output.append(`${first ? '' : '\n\n'}--- Slide ${index} ---`);
        first = false;
        started = true;
      }
      output.append(`\n${text}`);
      if (!output.remaining && output.truncated) return;
    }
  }
}

export async function readOfficeText(blob: Blob, mediaType: string, maxChars: number, signal: AbortSignal, budget?: TextArchiveBudget) {
  return withTextArchive(blob, signal, async archive => {
    const output = createTextOutput(maxChars);
    if (mediaType === documentMediaTypes.docx) await readWord(archive, output, signal);
    else if (mediaType === documentMediaTypes.xlsx) await readWorkbook(archive, output, signal);
    else await readPresentation(archive, output, signal);
    signal.throwIfAborted();
    return output.result();
  }, budget);
}
