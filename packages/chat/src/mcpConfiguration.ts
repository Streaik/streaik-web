export type McpInput = {
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
  choices?: string[];
  format?: string;
};
export type McpRemoteHeader = McpInput & { name: string; value?: string; variables?: Record<string, McpInput>; manualOnly?: boolean };
export type McpHeaderRow = { name: string; value: string };
export type StoredMcpCredentials = { fields: [string, string][]; rows: McpHeaderRow[] };
export type McpHeaderField = McpInput & { id: string; label: string; value: string; fixed?: boolean };
export type McpServerRecord = {
  id: string;
  title: string;
  registryName?: string;
  endpoint: string;
  source: 'manual' | 'registry';
  declarations: McpRemoteHeader[];
  auth: 'manual' | 'app' | 'oauth';
  requiresEntra?: true;
  extraNames: string[];
  needsSession?: boolean;
};

export const maxMcpServers = 64;
const maxHeaders = 24;
const templateToken = /\{([\w.-]+)\}/g;
const reservedHeader = /^(?:accept(?:-.*)?|connection|content-.*|cookie2?|host|origin|referer|user-agent|upgrade|transfer-encoding|expect|te|trailer|via|access-control-.*|set-cookie|permissions-policy|keep-alive|mcp-.*|proxy-.*|sec-.*|x-http-method(?:-override)?|x-method-override)$/i;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function mcpEndpoint(value: string): string | undefined {
  const raw = value.trim();
  if (raw.length > 2048 || !/^https?:\/\/[^/?#@]+(?:\/[\w.~-]+)*\/?$/i.test(raw) || /[\\\s]|\/(?:\.|\.\.)(?:\/|$)/.test(raw)) return;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.href;
  } catch { return; }
}

export function validMcpHeaderName(name: string) {
  // Accept-Crs selects the coordinate reference system in DSO resources, not the MCP transport media type.
  return name.toLowerCase() === 'accept-crs' ||
    (name.length <= 128 && /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && !reservedHeader.test(name));
}

function headerValue(value: string) {
  return value.length <= 8192 && value.trim() && !/[^\x20-\x7e]/.test(value);
}

export function parseMcpCredentials(value: unknown): StoredMcpCredentials | undefined {
  if (!isObject(value) || !Array.isArray(value.fields) || value.fields.length > maxHeaders ** 2 ||
      !Array.isArray(value.rows) || value.rows.length > maxHeaders) return;
  const fields: StoredMcpCredentials['fields'] = [];
  const rows: McpHeaderRow[] = [];
  for (const field of value.fields) {
    if (!Array.isArray(field) || field.length !== 2 || typeof field[0] !== 'string' || field[0].length > 2180 ||
        typeof field[1] !== 'string' || (field[1] !== '' && !headerValue(field[1]))) return;
    fields.push([field[0], field[1]]);
  }
  for (const row of value.rows) {
    if (!isObject(row) || typeof row.name !== 'string' || !validMcpHeaderName(row.name) ||
        typeof row.value !== 'string' || !headerValue(row.value)) return;
    rows.push({ name: row.name, value: row.value });
  }
  return { fields, rows };
}

function stringField(value: unknown, max: number) {
  return typeof value === 'string' && value.length <= max ? value : undefined;
}

function input(value: Record<string, unknown>, secret: boolean): McpInput {
  const fallback = !secret ? stringField(value.default, 2048) : undefined;
  const choices = !secret && Array.isArray(value.choices) ? value.choices.slice(0, 32).filter((item): item is string =>
    typeof item === 'string' && !!headerValue(item)) : undefined;
  return { description: stringField(value.description, 500), isSecret: secret, isRequired: value.isRequired === true,
    default: fallback, choices: choices?.length ? choices : undefined, format: stringField(value.format, 24) };
}

/** Keep only form metadata. Secret defaults, values and choices are never read into form state or storage. */
export function mcpDeclarations(value: unknown): McpRemoteHeader[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxHeaders) return;
  const declarations: McpRemoteHeader[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isObject(item) || typeof item.name !== 'string' || !validMcpHeaderName(item.name)) return;
    const name = item.name;
    if (seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    const raw = stringField(item.value, 2048);
    const keys = raw ? [...new Set([...raw.matchAll(templateToken)].map(match => match[1]!))] : [];
    if (keys.length > maxHeaders) return;
    const inputs = isObject(item.variables) ? item.variables : {};
    const variableInput = (key: string) => {
      const definition = Object.hasOwn(inputs, key) && inputs[key];
      return isObject(definition) ? definition : {};
    };
    const secret = item.isSecret === true || /(?:authorization|token|api-key|secret)/i.test(name) ||
      Object.keys(inputs).some(key => variableInput(key).isSecret === true);
    const template = !!keys.length && !!raw && !/[{}]/.test(raw.replace(templateToken, ''));
    // Secret templates may declare a variable or a known scheme, never a literal secret.
    const safeTemplate = template && (!secret || /^(?:Bearer )?\{[\w.-]+\}$/i.test(raw!) ||
      (name.toLowerCase() === 'authorization' && /^Client-ID \{[\w.-]+\}$/i.test(raw!)));
    const variables = safeTemplate ? Object.fromEntries(keys.map(key => {
      const definition = variableInput(key);
      return [key, input(definition, secret || definition.isSecret === true)];
    })) : undefined;
    const manualOnly = item.manualOnly === true || (secret && ((!safeTemplate && item.isSecret !== true) || item.default !== undefined ||
      (item.value !== undefined && !safeTemplate) || (item.variables !== undefined && !safeTemplate)));
    declarations.push({ name, ...input(item, secret), manualOnly,
      value: safeTemplate || (!secret && !keys.length && raw && !/[{}]/.test(raw) && headerValue(raw)) ? raw : undefined,
      variables });
  }
  return declarations;
}

export function mcpHeaderFields(declarations: readonly McpRemoteHeader[], saved: ReadonlyMap<string, string>): McpHeaderField[] {
  return declarations.flatMap<McpHeaderField>(header => {
    const key = header.name.toLowerCase();
    if (!header.variables) return [{ ...header, id: key, label: header.name,
      value: header.value ?? saved.get(key) ?? header.default ?? '', fixed: header.value !== undefined }];
    return Object.entries(header.variables).map(([name, variable]) => {
      const id = `${key}:${name}`;
      return { ...variable, id, label: name, description: variable.description ?? header.description,
        isRequired: header.isRequired || variable.isRequired, value: saved.get(id) ?? variable.default ?? '' };
    });
  });
}

export function resolveMcpHeaders(declarations: readonly McpRemoteHeader[], saved: ReadonlyMap<string, string>, rows: readonly McpHeaderRow[]): Headers {
  const headers = new Headers();
  const fields = new Map(mcpHeaderFields(declarations, saved).map(field => [field.id, field]));
  const seen = new Set(declarations.map(header => header.name.toLowerCase()));
  function append(name: string, value: string) {
    if (!validMcpHeaderName(name) || !headerValue(value)) throw new Error('Enter a valid HTTP header name and value.');
    headers.set(name, value);
  }
  function validate(field: McpHeaderField) {
    const { value } = field;
    if (!value.trim() || !headerValue(value) || /\{[\w.-]+\}/.test(value)) throw new Error('Fill in the required header fields.');
    if ((field.choices && !field.choices.includes(value)) || (field.format === 'number' && !Number.isFinite(Number(value))) ||
        (field.format === 'boolean' && value !== 'true' && value !== 'false')) throw new Error('Enter a valid value for each header field.');
    return value;
  }
  for (const header of declarations) {
    const key = header.name.toLowerCase();
    if (header.variables) {
      const variables = Object.keys(header.variables).map(name => fields.get(`${key}:${name}`)!);
      if (variables.every(field => !field.isRequired && !field.value)) continue;
      append(header.name, header.value!.replace(templateToken, (_, name: string) => validate(fields.get(`${key}:${name}`)!)));
    } else {
      const field = fields.get(key)!;
      if (field.isRequired || field.value) append(header.name, validate(field));
    }
  }
  if (rows.length > maxHeaders) throw new Error('Too many custom headers.');
  for (const { name, value } of rows) {
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error('Header names must be unique.');
    seen.add(key);
    append(name, value);
  }
  return headers;
}

/** Use the sanitized form declarations, including template variables, rather than header names alone. */
export function mcpHasSecretHeaders(declarations: readonly McpRemoteHeader[]) {
  return declarations.some(header => header.manualOnly || header.isSecret ||
    Object.values(header.variables ?? {}).some(variable => variable.isSecret));
}

export function parseMcpServer(value: unknown): McpServerRecord | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || !/^[\w.-]{1,80}$/.test(value.id) || typeof value.endpoint !== 'string' ||
      typeof value.title !== 'string' || !value.title.trim() || value.title.length > 160 ||
      (value.source !== 'registry' && value.source !== 'manual') || (value.auth !== 'manual' && value.auth !== 'app' && value.auth !== 'oauth') ||
      !Array.isArray(value.extraNames) || value.extraNames.length > maxHeaders ||
      (value.auth === 'app' && value.source === 'manual' && (value.extraNames.length > 0 || value.needsSession === true)) ||
      (value.auth === 'oauth' && (value.requiresEntra === true || value.extraNames.length > 0 || value.needsSession === true)) ||
      !value.extraNames.every(name => typeof name === 'string' && validMcpHeaderName(name))) return;
  const endpoint = mcpEndpoint(value.endpoint);
  const declarations = mcpDeclarations(value.declarations);
  if (!endpoint || !declarations || (value.source === 'manual' && declarations.length)) return;
  const registryName = value.source === 'registry' ? stringField(value.registryName, 240) : undefined;
  return { id: value.id, title: value.title, endpoint, source: value.source, auth: value.auth, declarations, extraNames: value.extraNames,
    ...(registryName?.trim() && { registryName }),
    ...(value.source === 'registry' && value.requiresEntra === true && { requiresEntra: true as const }),
    needsSession: value.needsSession === true };
}
