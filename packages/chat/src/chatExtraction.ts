import type { ChatMessage, ExtractionField, Gateway, HostedExtraction } from '@streaik/gateway';
import { isJsonObject } from './structure.ts';
import type { Structure } from './structure.ts';
import { extractionFields } from './extractionPlugin.ts';
import { attachmentByteLimit } from './chatAttachments.ts';
import { canExtractFileText, createFileTextConverter } from './fileText.ts';
import { mediaTypeForFile } from './fileMediaTypes.ts';

export type ExtractionSettings = Partial<Omit<HostedExtraction, 'type'>> & { enabled: boolean; execution: 'client' | 'hosted' };
export type FileReadSettings = Pick<ExtractionSettings, 'enabled' | 'execution'>;
export function fileReadSettings(value: unknown): FileReadSettings | undefined {
  if (!isJsonObject(value) || value.type !== 'file_read' && typeof value.enabled !== 'boolean') return;
  return { enabled: typeof value.enabled === 'boolean' ? value.enabled : value.type === 'file_read',
    execution: value.execution === 'server' || value.execution === 'hosted' ? 'hosted' : 'client' };
}

export function agentFileRead(settings: FileReadSettings) {
  return { type: 'file_read', execution: settings.execution === 'hosted' ? 'server' : 'client' } as const;
}

export function attachmentConfigurationError(read?: FileReadSettings, extraction?: ExtractionSettings) {
  if (read?.enabled && extraction?.enabled && read.execution !== extraction.execution)
    return 'File read and Extraction must use the same execution mode.';
}
export const extractionReasoning = ['provider-default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export function extractionStructures(structures: readonly Structure[]) {
  return structures.flatMap(({ id, format }) => {
    try { return [{ id, label: format.name, fields: extractionFields(format.schema) }]; }
    catch { return []; }
  }).sort((a, b) => a.label.localeCompare(b.label));
}

// Store the portable field snapshot, not an identifier from the local Structure library.
export function extractionSettings(value: unknown): ExtractionSettings | undefined {
  if (!isJsonObject(value) || value.type !== 'extraction' && typeof value.enabled !== 'boolean') return;
  const { model, fields, referenceDate, reasoning, maxOutputTokens } = value;
  return { enabled: value.type === 'extraction' || value.enabled === true,
    execution: value.execution === 'server' || value.execution === 'hosted' ? 'hosted' : 'client',
    ...(typeof model === 'string' && model && { model }),
    ...(isJsonObject(fields) && { fields: fields as HostedExtraction['fields'] }),
    ...(typeof referenceDate === 'string' && referenceDate && { referenceDate }),
    ...(extractionReasoning.some(level => level === reasoning) && { reasoning: reasoning as HostedExtraction['reasoning'] }),
    ...(typeof maxOutputTokens === 'number' && { maxOutputTokens }) };
}

export function extractionDescriptor(settings: ExtractionSettings): HostedExtraction {
  const { fields, model, referenceDate, reasoning, maxOutputTokens } = settings;
  return { type: 'extraction', fields: fields ?? {}, ...(model && { model }), ...(referenceDate && { referenceDate }),
    ...(reasoning && { reasoning }), ...(maxOutputTokens !== undefined && { maxOutputTokens }) };
}

export function agentExtraction(settings: ExtractionSettings) {
  return { ...extractionDescriptor(settings), execution: settings.execution === 'hosted' ? 'server' : 'client' };
}

function validValue(field: ExtractionField, value: unknown) {
  if (value === null) return true;
  const kind = field.type === 'list' ? field.items : field.type;
  const valid = (item: unknown) => kind === 'number' || kind === 'duration'
    ? typeof item === 'number' && Number.isFinite(item) && (kind !== 'duration' || item >= 0)
      && (!('integer' in field) || !field.integer || Number.isInteger(item))
      && (!('decimals' in field) || field.decimals === undefined || Number(item.toFixed(field.decimals)) === item)
    : typeof item === 'string';
  return field.type === 'list' ? Array.isArray(value) && value.every(valid) : valid(value);
}

function extractedJson(response: unknown, fields: HostedExtraction['fields']) {
  const answers = isJsonObject(response) && response.answers;
  if (!isJsonObject(answers) || Object.keys(answers).length !== Object.keys(fields).length) throw new Error('Incomplete extraction response.');
  return JSON.stringify(Object.fromEntries(Object.entries(fields).map(([id, field]) => {
    const answer = answers[id];
    if (!Object.hasOwn(answers, id) || !isJsonObject(answer) || answer.type === 'refusal' || answer.type !== field.type ||
        !Object.hasOwn(answer, 'value') || !validValue(field, answer.value)) throw new Error(`Invalid extraction answer for ${id}.`);
    return [id, answer.value];
  })));
}

// Created with the turn snapshot, so browser tool continuations reuse only that turn's successful extractions.
export function extractionTurn(settings: ExtractionSettings | undefined, extract: Gateway['extract'], read?: FileReadSettings) {
  const tool = settings?.enabled ? extractionDescriptor(settings) : undefined;
  const cache = new Map<string, string>();
  const decoded = new Map<string, string>();
  return async (messages: ChatMessage[], current: string | undefined, gatewayRoute: boolean, signal?: AbortSignal):
    Promise<{ messages: ChatMessage[]; server?: HostedExtraction; serverRead?: boolean }> => {
    const invalid = attachmentConfigurationError(read, settings);
    if (invalid) throw new Error(invalid);
    if (!tool && !read?.enabled) return { messages };
    if (!messages.some(message => message.role === 'user' && message.parts.some(part => part.type === 'file'))) return { messages };
    signal?.throwIfAborted();
    if (tool && !Object.keys(tool.fields).length) throw new Error('Choose a compatible Structure for Extraction.');
    if ((read?.enabled && read.execution === 'hosted') || (tool && settings?.execution === 'hosted')) {
      if (!gatewayRoute) throw new Error(read?.enabled ? 'Server File read requires a Gateway route.' : 'Server extraction requires a Gateway route.');
      return { messages, server: tool, ...(read?.enabled && { serverRead: true }) };
    }
    const model = tool?.model ?? current;
    const converter = read?.enabled ? createFileTextConverter({ ocr: true, signal, maxChars: attachmentByteLimit }) : undefined;
    async function prepare(part: Extract<ChatMessage['parts'][number], { type: 'file' }>): Promise<ChatMessage['parts'][number]> {
      signal?.throwIfAborted();
      const { filename = 'attachment', mediaType, url } = part;
      const type = mediaTypeForFile(mediaType, filename);
      if (converter && (/^https?:\/\//i.test(url) || !canExtractFileText(type, true))) {
        if (tool) throw new Error('The complete document could not be converted to text.');
        return part;
      }
      const prefix = `data:${mediaType};base64,`;
      if (!url.startsWith(prefix) || url.length === prefix.length) throw new Error('Extraction requires inline attachments.');
      const key = JSON.stringify([filename, url]);
      let text = decoded.get(key);
      if (converter && text === undefined) {
        const blob = new Blob([Uint8Array.from(atob(url.slice(prefix.length)), char => char.charCodeAt(0))], { type });
        const result = await converter.read(blob, type, filename);
        signal?.throwIfAborted();
        if (!result?.text.trim() || result.truncated) throw new Error('The complete document could not be converted to text.');
        text = result.text;
        decoded.set(key, text);
      }
      if (!tool) return { type: 'text', text: `\n\nFile: ${JSON.stringify(filename)}\n${text}`,
        providerMetadata: { streaik: { attachmentName: filename } } };
      if (!model) throw new Error('Choose a language model for Extraction.');
      const resultKey = `${model}:${key}`;
      let json = cache.get(resultKey);
      if (!json) {
        const response = await extract(model, tool.fields, text !== undefined ? [{ type: 'text', text }] : [{ type: 'file', filename, mediaType,
          data: { type: 'data', data: url.slice(prefix.length) } }], tool.referenceDate, signal,
          { reasoning: tool.reasoning, maxOutputTokens: tool.maxOutputTokens });
        signal?.throwIfAborted();
        json = extractedJson(response, tool.fields);
        cache.set(resultKey, json);
      }
      return { type: 'text', text: `${filename}\n${json}` };
    }
    try {
      const history: ChatMessage[] = [];
      for (const message of messages) {
        if (message.role !== 'user') { history.push(message); continue; }
        const parts: ChatMessage['parts'] = [];
        for (const part of message.parts) {
          parts.push(part.type === 'file' ? await prepare(part) : part);
        }
        history.push({ ...message, parts });
      }
      return { messages: history };
    } finally { await converter?.close(); }
  };
}
