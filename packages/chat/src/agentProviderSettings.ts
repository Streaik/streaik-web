import type { AgentDefinition, AgentModel, JsonObject } from './agentDefinition.ts';
import { chatProviderForModel, chatProviderRequest, chatProviders, nativeObject } from './providerChat/settings.ts';
import type { ChatProviderId, NativeOptions, NativeValue, ProviderChatSettings } from './providerChat/settings.ts';
import { savedAnthropicHeaders } from './providerChat/anthropic/options.ts';
import { googleResponseFormats, withGoogleResponseFormats } from './providerChat/google/options.ts';
import { shellSkillKey } from './providerChat/openai/shellSkills.ts';
import { migrateAgentMcpClient } from './agentMcpClient.ts';

export function agentProviderOptions(model: AgentModel) {
  const body = nativeObject(model.providerMetadata);
  if (chatProviderForModel(model.id) !== 'anthropic') return body;
  const headers = savedAnthropicHeaders(nativeObject(model.providerHeaders) ?? {});
  return body || Object.keys(headers).length ? { ...body, ...headers } : undefined;
}

export function withAgentProviderOptions(model: AgentModel, options: NativeOptions): AgentModel {
  // Form state allows undefined; portable agent definitions contain JSON only.
  const metadata = JSON.parse(JSON.stringify(options)) as JsonObject;
  const { providerMetadata: _previous, ...rest } = model;
  if (chatProviderForModel(model.id) === 'anthropic') {
    const { providerHeaders: _previousHeaders, ...target } = rest;
    const retained = Object.entries(nativeObject(_previousHeaders) ?? {}).filter(([name]) => !/^anthropic-(version|beta)$/i.test(name));
    const headers = { ...Object.fromEntries(retained), ...savedAnthropicHeaders(options) } as JsonObject;
    const body = Object.fromEntries(Object.entries(metadata).filter(([name]) => !/^anthropic-(version|beta)$/i.test(name)));
    return { ...target, ...(Object.keys(body).length && { providerMetadata: body }),
      ...(Object.keys(headers).length && { providerHeaders: headers }) };
  }
  return Object.keys(metadata).length ? { ...rest, providerMetadata: metadata } : rest;
}

function ownOption(options: NativeOptions, key: string) {
  return Object.hasOwn(options, key) ? options[key] : undefined;
}

function optionKeys(left: NativeOptions, right: NativeOptions) {
  return new Set([...Object.keys(left), ...Object.keys(right)]);
}

function equalOption(left?: NativeValue, right?: NativeValue): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, i) => equalOption(value, right[i]));
  }
  const a = nativeObject(left), b = nativeObject(right);
  return !!a && !!b && [...optionKeys(a, b)].every(key => equalOption(ownOption(a, key), ownOption(b, key)));
}

// Tools, response includes, and Shell skills are edited individually, not as ordered lists.
function optionListKey(field: string, value: NativeValue) {
  if (field === 'include') return typeof value === 'string' ? value : undefined;
  if (field === 'skills') return shellSkillKey(value);
  if (field !== 'tools') return;
  const tool = nativeObject(value);
  if (typeof tool?.type !== 'string') return;
  const kind = tool.type.replace(/_\d{8}$/, '');
  return kind !== tool.type ? kind : JSON.stringify([kind, tool.name ?? tool.server_label]);
}

function optionList(value?: NativeValue): readonly NativeValue[] {
  return Array.isArray(value) ? value : [];
}

type OptionScope = 'provider' | 'agent' | 'shell' | 'shell-environment' | 'nested';

function childScope(scope: OptionScope, key: string): OptionScope {
  if (scope === 'provider' && key === 'agent') return 'agent';
  if (scope === 'shell' && key === 'environment') return 'shell-environment';
  return 'nested';
}

function isKeyedList(scope: OptionScope, key: string) {
  return (key === 'tools' && (scope === 'provider' || scope === 'agent')) || (key === 'include' && scope === 'provider')
    || (key === 'skills' && scope === 'shell-environment');
}

function sharedOptions(left: NativeOptions, right: NativeOptions, scope: OptionScope): NativeOptions {
  return Object.fromEntries(Object.entries(left).flatMap(([key, value]) => {
    if (value === undefined) return [];
    const other = ownOption(right, key);
    if (equalOption(value, other)) return [[key, value]];
    const a = nativeObject(value), b = nativeObject(other);
    if (a && b) return [[key, sharedOptions(a, b, childScope(scope, key))]];
    if (!isKeyedList(scope, key)) return [];
    const candidates = optionList(other);
    const common = optionList(value).filter(item => candidates.some(match => equalOption(item, match)));
    return common.length ? [[key, common]] : [];
  }));
}

export function sharedAgentProviderOptions(models: readonly AgentModel[]): NativeOptions {
  const [first, ...rest] = models;
  return rest.reduce<NativeOptions>((shared, model) => {
    const current = agentProviderOptions(model) ?? {};
    const common = sharedOptions(shared, current, 'provider');
    if (!first || chatProviderForModel(first.id) !== 'google') return common;
    // Treat each format as an entry even when a model uses the single-object form.
    // Expose only entries actually shared; a partial object could lack its discriminator.
    const formats = googleResponseFormats(current.response_format);
    return withGoogleResponseFormats(common, googleResponseFormats(shared.response_format)
      .filter(item => formats.some(match => equalOption(item, match))));
  },
    first ? agentProviderOptions(first) ?? {} : {});
}

function patchOptions(current: NativeOptions, previous: NativeOptions, next: NativeOptions, scope: OptionScope): NativeOptions {
  const changes: [string, NativeValue | undefined][] = [];
  for (const key of optionKeys(previous, next)) {
    const before = ownOption(previous, key), after = ownOption(next, key);
    if (equalOption(before, after)) continue;
    const saved = ownOption(current, key);
    const updated = isKeyedList(scope, key) && (Array.isArray(before) || Array.isArray(after))
      ? patchOptionList(key, saved, before, after) : patchOption(saved, before, after, childScope(scope, key));
    if (!equalOption(saved, updated)) changes.push([key, updated]);
  }
  return changes.length ? { ...current, ...Object.fromEntries(changes) } : current;
}

function patchOption(saved: NativeValue | undefined, before: NativeValue | undefined, after: NativeValue | undefined,
  scope: OptionScope = 'nested'): NativeValue | undefined {
  const oldObject = nativeObject(before), newObject = nativeObject(after);
  return newObject && (oldObject || before === undefined)
    ? patchOptions(nativeObject(saved) ?? {}, oldObject ?? {}, newObject, scope) : after;
}

function patchOptionList(field: string, saved?: NativeValue, before?: NativeValue, after?: NativeValue) {
  const previous = optionList(before), next = optionList(after);
  const changes = new Map<string, { before?: NativeValue; after?: NativeValue }>();
  for (const value of previous) {
    const key = optionListKey(field, value);
    if (key !== undefined) changes.set(key, { before: value });
  }
  for (const value of next) {
    const key = optionListKey(field, value);
    if (key !== undefined) changes.set(key, { before: changes.get(key)?.before, after: value });
  }
  for (const [key, change] of changes) if (equalOption(change.before, change.after)) changes.delete(key);
  const result = optionList(saved).flatMap(value => {
    const key = optionListKey(field, value);
    if (key === undefined) return [value];
    const change = changes.get(key);
    if (!change) return [value];
    changes.delete(key);
    // Adding a skill in All must neither replace an existing snapshot nor unpin a version.
    if (field === 'skills' && change.before === undefined) return [value];
    const scope = field === 'tools' && nativeObject(change.after)?.type === 'shell' ? 'shell' : 'nested';
    const updated = patchOption(value, change.before, change.after, scope);
    return updated === undefined ? [] : [updated];
  });
  for (const { after: value } of changes.values()) if (value !== undefined) result.push(value);
  return result.length ? result : undefined;
}

function patchGoogleFormats(current: NativeOptions, before?: NativeValue, after?: NativeValue): NativeOptions {
  const formats = [...googleResponseFormats(current.response_format)];
  const prior = googleResponseFormats(before);
  const next = [...googleResponseFormats(after)];
  let changed = false;
  // Match the same type, preferring an exact match so imported duplicate entries aren't collapsed.
  for (const item of prior) {
    let index = next.findIndex(candidate => equalOption(candidate, item));
    if (index >= 0) { next.splice(index, 1); continue; }
    index = next.findIndex(candidate => nativeObject(item)?.type !== undefined && nativeObject(candidate)?.type === nativeObject(item)?.type);
    const replacement = index < 0 ? undefined : next.splice(index, 1)[0];
    const saved = formats.findIndex(candidate => equalOption(candidate, item));
    if (saved >= 0) {
      if (replacement === undefined) formats.splice(saved, 1);
      else formats[saved] = replacement;
      changed = true;
    }
  }
  for (const item of next) {
    const type = nativeObject(item)?.type;
    if (formats.some(candidate => equalOption(candidate, item) || type !== undefined && nativeObject(candidate)?.type === type)) continue;
    formats.push(item);
    changed = true;
  }
  return changed ? withGoogleResponseFormats(current, formats) : current;
}

/** Replay only the edited options against each model's own data. */
export function patchAgentProviderModels(models: readonly AgentModel[], provider: ChatProviderId, previous: NativeOptions, next: NativeOptions) {
  const editFormats = provider === 'google' && !equalOption(previous.response_format, next.response_format);
  const { response_format: beforeFormat, ...beforeOther } = previous;
  const { response_format: afterFormat, ...afterOther } = next;
  // Google uses one object for multiple cards, so removing its last shared field must not clear per-model fields.
  const clearSharedGeneration = provider === 'google' && !!nativeObject(previous.generation_config) && next.generation_config === undefined;
  const fields = editFormats ? afterOther : next;
  const change = clearSharedGeneration ? { ...fields, generation_config: {} } : fields;
  return models.map(model => {
    if (chatProviderForModel(model.id) !== provider) return model;
    const current = agentProviderOptions(model) ?? {};
    const patched = patchOptions(current, editFormats ? beforeOther : previous, change, 'provider');
    const updated = editFormats ? patchGoogleFormats(patched, beforeFormat, afterFormat) : patched;
    if (updated === current) return model;
    if (clearSharedGeneration && !Object.values(nativeObject(updated.generation_config) ?? {}).some(value => value !== undefined)) {
      const { generation_config: _cleared, ...rest } = updated;
      return withAgentProviderOptions(model, rest);
    }
    return withAgentProviderOptions(model, updated);
  });
}

export function agentChatProviderSettings(model?: AgentModel) {
  if (!model) return;
  const provider = chatProviderForModel(model.id);
  const options = agentProviderOptions(model);
  return provider && options ? { [provider]: options } : undefined;
}

/** A provider document is atomic. An empty saved document explicitly clears the default. */
export function appAgentProviderDefaults(models: readonly AgentModel[], candidates: readonly string[]): ProviderChatSettings {
  const provider = candidates[0] && chatProviderForModel(candidates[0]);
  if (!provider || candidates.some(id => chatProviderForModel(id) !== provider)) return {};
  const options = candidates.map(id => agentProviderOptionsForId(models, id));
  const first = options[0];
  return first && options.every(option => equalOption(first, option)) ? { [provider]: first } : {};
}

function agentProviderOptionsForId(models: readonly AgentModel[], id: string) {
  const model = models.find(model => model.id === id && (model.type == null || model.type === 'language'));
  return model && agentProviderOptions(model);
}

export function agentProviderRequest(model: AgentModel) {
  return chatProviderRequest(agentChatProviderSettings(model), model.id);
}

function persistentModel(model: AgentModel): AgentModel {
  const provider = chatProviderForModel(model.id);
  const options = agentProviderOptions(model);
  if (provider !== 'openai' || !options) return model;
  const safe = chatProviders.openai.persist(options, { keepInlineShellSkills: true });
  return safe === options ? model : withAgentProviderOptions(model, safe);
}

export function persistentAgentDefinition(agent: AgentDefinition): AgentDefinition {
  agent = migrateAgentMcpClient(agent);
  // Keep the legacy entry even when a model collection takes precedence. Redact
  // both shapes on disk, but keep the live definition intact for this session.
  return { ...agent, ...(agent.model && { model: persistentModel(agent.model) }),
    ...(agent.models && { models: agent.models.map(persistentModel) }) };
}
