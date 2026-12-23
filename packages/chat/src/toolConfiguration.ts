export const toolCallers = ['direct', 'programmatic'] as const;
export type ToolCaller = typeof toolCallers[number];
export type ToolOptions = { allowed_callers?: readonly ToolCaller[]; defer_loading?: boolean; async?: true };
export type ToolConfiguration = Readonly<Record<string, ToolOptions>>;
export type HostedConfigurableKind = 'date_time' | 'resource_search' | 'skill_discovery';
export const hostedToolConfigurationKey = (kind: HostedConfigurableKind) => `hosted:${kind}`;
export const hostedApprovalValue = (value: unknown) => value === 'always' || value === 'never' ? value : undefined;

export function toolOptions(value: unknown): ToolOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const { allowed_callers, defer_loading, async } = value as Record<string, unknown>;
  return {
    ...(Array.isArray(allowed_callers) && { allowed_callers: [...new Set(allowed_callers.filter(
      (caller): caller is ToolCaller => caller === 'direct' || caller === 'programmatic'))] }),
    ...(typeof defer_loading === 'boolean' && { defer_loading }),
    ...(async === true && { async: true as const }),
  };
}

export function normalizeToolConfiguration(value: unknown): ToolConfiguration {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
    const options = toolOptions(entry);
    return key && Object.keys(options).length ? [[key, options]] : [];
  }));
}

export function wireToolOptions(options: ToolOptions): ToolOptions {
  return {
    ...(options.allowed_callers?.length && { allowed_callers: options.allowed_callers }),
    ...(options.defer_loading !== undefined && { defer_loading: options.defer_loading }),
    ...(options.async === true && { async: true as const }),
  };
}

export function namespaceName(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '').slice(0, 64) || 'tools';
}
