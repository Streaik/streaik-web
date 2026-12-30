import type { ChatMessage, ExtractionField, Gateway, HostedExtraction } from '@streaik/gateway';
import { isJsonObject } from './structure.ts';
import type { Structure } from './structure.ts';
import { extractionFields } from './extractionPlugin.ts';

export type ExtractionSettings = Partial<Omit<HostedExtraction, 'type'>> & { enabled: boolean; execution: 'client' | 'hosted' };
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
export function extractionTurn(settings: ExtractionSettings, extract: Gateway['extract']) {
  const tool = extractionDescriptor(settings);
  const cache = new Map<string, string>();
  return async (messages: ChatMessage[], current: string | undefined, gatewayRoute: boolean, signal?: AbortSignal):
    Promise<{ messages: ChatMessage[]; server?: HostedExtraction }> => {
    if (!messages.some(message => message.role === 'user' && message.parts.some(part => part.type === 'file'))) return { messages };
    signal?.throwIfAborted();
    if (!Object.keys(tool.fields).length) throw new Error('Choose a compatible Structure for Extraction.');
    if (settings.execution === 'hosted') {
      if (!gatewayRoute) throw new Error('Server extraction requires a Gateway route.');
      return { messages, server: tool };
    }
    const model = tool.model ?? current;
    if (!model) throw new Error('Choose a language model for Extraction.');
    const history: ChatMessage[] = [];
    for (const message of messages) {
      if (message.role !== 'user') { history.push(message); continue; }
      const parts: ChatMessage['parts'] = [];
      for (const part of message.parts) {
        if (part.type !== 'file') { parts.push(part); continue; }
        const { filename = 'attachment', mediaType, url } = part;
        const prefix = `data:${mediaType};base64,`;
        if (!url.startsWith(prefix) || url.length === prefix.length) throw new Error('Extraction requires inline attachments.');
        const key = JSON.stringify([model, filename, url]);
        let json = cache.get(key);
        if (!json) {
          const response = await extract(model, tool.fields, [{ type: 'file', filename, mediaType,
            data: { type: 'data', data: url.slice(prefix.length) } }], tool.referenceDate, signal,
            { reasoning: tool.reasoning, maxOutputTokens: tool.maxOutputTokens });
          signal?.throwIfAborted();
          json = extractedJson(response, tool.fields);
          cache.set(key, json);
        }
        parts.push({ type: 'text', text: `${filename}\n${json}` });
      }
      history.push({ ...message, parts });
    }
    return { messages: history };
  };
}
