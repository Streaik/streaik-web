import type { NativeOptions, NativeValue } from '../settings.ts';

export const list = (value?: NativeValue): readonly NativeValue[] => Array.isArray(value) ? value : [];
export const object = (value?: NativeValue): NativeOptions =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as NativeOptions : {};
export const typedItem = (value: NativeValue | undefined, type: string) =>
  list(value).map(object).find(item => item.type === type);

// Edit a native list in place without reordering other entries or dropping types a newer provider supports.
export function updateTypedItem(value: NativeValue | undefined, type: string, next?: NativeOptions) {
  const items = list(value);
  const replacement = next && { ...next, type };
  const index = items.findIndex(item => object(item).type === type);
  const updated = index === -1 ? (replacement ? [...items, replacement] : items)
    : replacement ? items.map((item, i) => i === index ? replacement : item) : items.filter((_, i) => i !== index);
  return updated.length ? updated : undefined;
}

export function toggleInclude(value: NativeValue | undefined, key: string, enabled: boolean) {
  const entries = list(value).filter(item => item !== key);
  return enabled ? [...entries, key] : entries.length ? entries : undefined;
}

export const encryptedReasoningInclude = 'reasoning.encrypted_content';

export function setOpenAIReasoningChoice(value: NativeOptions, choice?: string): NativeOptions {
  const { effort: _effort, experimental: original, ...reasoning } = object(value.reasoning);
  const { persistent: _persistent, ...experimental } = object(original);
  if (choice === 'persistent') return {
    ...value, reasoning: { ...reasoning, experimental: { ...experimental, persistent: { deadline: '24h' } } },
    tools: updateTypedItem(value.tools, 'clock', {})!,
  };
  return { ...value, reasoning: { ...reasoning, ...(choice && { effort: choice }),
    ...(Object.keys(experimental).length && { experimental }) } };
}

export function normalizeOpenAIOptions(value: NativeOptions): NativeOptions {
  if (!Object.hasOwn(value, 'includeEncryptedReasoning')) return value;
  const { includeEncryptedReasoning, ...native } = value;
  if (includeEncryptedReasoning === false) return { ...native,
    include: list(native.include).filter(item => item !== encryptedReasoningInclude) };
  return native;
}

export function openAIResponseIncludes(value: NativeOptions): NativeValue {
  const { include = [encryptedReasoningInclude] } = normalizeOpenAIOptions(value);
  return include;
}

export const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const summaries = ['auto', 'concise', 'detailed'];
export const tiers = ['auto', 'default', 'flex', 'scale', 'priority', 'fast', 'ultrafast'];

function containerOptions(tool: NativeOptions, persist: boolean): NativeOptions {
  const key = tool.type === 'shell' ? 'environment' : tool.type === 'code_interpreter' ? 'container' : undefined;
  if (!key) return tool;
  const container = object(tool[key]);
  const policy = object(container.network_policy);
  if (!Array.isArray(policy.domain_secrets)) return tool;
  const domain_secrets = list(policy.domain_secrets).map(object).flatMap(secret => {
    if (persist) {
      const { value: _secret, ...metadata } = secret;
      return [metadata];
    }
    return typeof secret.domain === 'string' && secret.domain.trim() && typeof secret.name === 'string' && secret.name.trim()
      && typeof secret.value === 'string' && secret.value.length ? [secret] : [];
  });
  const { domain_secrets: _old, ...rest } = policy;
  return { ...tool, [key]: { ...container, network_policy: { ...rest, ...(domain_secrets.length && { domain_secrets }) } } };
}

export function persistOpenAIOptions(value: NativeOptions, { keepInlineShellSkills = false } = {}): NativeOptions {
  return Array.isArray(value.tools) ? { ...value, tools: list(value.tools).map(item => {
    const tool = object(item);
    if (tool.type === 'code_interpreter') return containerOptions(tool, true);
    if (tool.type !== 'shell') return item;
    const safe = containerOptions(tool, true);
    if (keepInlineShellSkills) return safe;
    const environment = object(safe.environment);
    if (!Array.isArray(environment.skills)) return safe;
    const { skills: _old, ...rest } = environment;
    const skills = list(environment.skills).filter(skill => object(skill).type !== 'inline');
    return { ...safe, environment: { ...rest, ...(skills.length && { skills }) } };
  }) } : value;
}

export function openAIChatOptions(value: NativeOptions, allowClientSearch = false, onTool?: (index: number) => void): NativeOptions {
  // Managed session options are native to the session endpoint, not the Responses endpoint.
  const native = normalizeOpenAIOptions(value);
  const { agent: _agent, environment: _environment, tools: saved, ...response } = native;
  const tools = list(saved).flatMap((item, index) => {
    const includeTool = (entry: NativeValue) => { onTool?.(index); return [entry]; };
    const tool = object(item);
    if (tool.type === 'tool_search' && tool.execution === 'client' && !allowClientSearch) return [];
    if (tool.type === 'shell') {
      const environment = object(tool.environment);
      if (environment.type === 'local' || environment.type === 'container_reference') return [];
      const { skills: configured, ...rest } = environment;
      const skills = list(configured).filter(item => {
        const skill = object(item);
        return skill.type !== 'skill_reference' || typeof skill.skill_id === 'string' && skill.skill_id.trim();
      });
      return includeTool(containerOptions({ ...tool, environment: { ...rest, ...(skills.length && { skills }) } }, false));
    }
    if (tool.type === 'code_interpreter') return tool.container === '' ? [] : includeTool(containerOptions(tool, false));
    if (tool.type === 'file_search' && Array.isArray(tool.vector_store_ids) && !tool.vector_store_ids.length) return [];
    return includeTool(item);
  });
  const reasoning = object(response.reasoning);
  const persistent = !!object(reasoning.experimental).persistent;
  const include = openAIResponseIncludes(native);
  if (!persistent) return { ...response, include, ...(tools.length && { tools }) };
  const { effort: _effort, ...settings } = reasoning;
  return { ...response, reasoning: settings,
    include: toggleInclude(include, encryptedReasoningInclude, true)!, tools: updateTypedItem(tools, 'clock', {})! };
}

export const openAIChatHeaders = (config: NativeOptions) => object(config.multi_agent).enabled === true
  ? { 'OpenAI-Beta': 'responses_multi_agent=v1' } : undefined;
