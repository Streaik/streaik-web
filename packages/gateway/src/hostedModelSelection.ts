import { asRecord } from './directMetrics.ts';

export type HostedModelSelection = { model: string; models: readonly string[] };

const selector = 'select_model';

export function qualifiedModelProvider(id: unknown) {
  if (typeof id !== 'string') return;
  const slash = id.indexOf('/');
  const provider = id.slice(0, slash);
  if (slash > 0 && /^[a-z0-9-]+$/.test(provider) && id.slice(slash + 1).trim()) return provider;
}

export function modelSelection(value: unknown): HostedModelSelection | undefined {
  const selection = asRecord(value);
  const { model, models } = selection ?? {};
  if (typeof model !== 'string' || !qualifiedModelProvider(model) || !Array.isArray(models) || models.length < 2 ||
    new Set(models).size !== models.length || !models.every(qualifiedModelProvider)) return;
  return { model, models };
}

export function apiChatModelSelectionTool({ models }: HostedModelSelection) {
  return { name: selector, inputSchema: { type: 'object', [selector]: { models } } };
}

export function readApiChatModelSelection(model: unknown, tools: unknown) {
  if (!Array.isArray(tools)) return;
  const tool = tools.map(asRecord).find(tool => tool?.name === selector);
  const schema = asRecord(tool?.inputSchema);
  if (schema?.type === 'object') return modelSelection({ model, models: asRecord(schema[selector])?.models });
}

export function withResponsesModelSelection(body: RequestInit['body'], { model, models }: HostedModelSelection) {
  if (typeof body !== 'string') return body;
  const request = JSON.parse(body);
  return JSON.stringify({ ...request, model, tools: [...(request.tools ?? []), { type: selector, name: selector, models }] });
}

export function modelSelectionProviders(selection: HostedModelSelection) {
  return [...new Set(selection.models.map(qualifiedModelProvider).filter((provider): provider is string => provider !== undefined))];
}
