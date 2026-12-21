import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import formTools from '../../streaik-catalog/metadata/tools/form-schemas.cjs';

// The committed snapshot makes web builds independent of the sibling checkout.
// Regenerate deliberately from the desired revision of streaik-catalog.
const source = new URL('../../streaik-catalog/metadata/', import.meta.url);
const output = new URL('../packages/chat/src/provider-directory.json', import.meta.url);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const read = (file) => readFileSync(new URL(file, source), 'utf8').replace(/\r\n/g, '\n');
const manifest = read('index.json');
const files = new Map(JSON.parse(manifest).files.map(({ file, sha256 }) => [file, sha256]));

function verified(file) {
  const content = read(file);
  if (sha256(content) !== files.get(file)) throw new Error(`Catalog manifest does not match ${file}.`);
  return JSON.parse(content);
}

function tokenPricing(id) {
  const file = `pricing/providers/${id}.json`;
  if (!files.has(file)) return;
  const rate = (value) => typeof value === 'string' && value.trim() ? Number(value) : value;
  return Object.fromEntries(Object.entries(verified(file)).flatMap(([model, { pricing }]) => {
    const input = rate(pricing?.input), output = rate(pricing?.output);
    const valid = (value) => Number.isFinite(value) && value >= 0;
    if (!model.startsWith(`${id}/`) || !valid(input) || !valid(output)) return [];
    const cacheRead = rate(pricing.input_cache_read), cacheWrite = rate(pricing.input_cache_write);
    return [[model, { input, output, ...(valid(cacheRead) && { cacheRead }), ...(valid(cacheWrite) && { cacheWrite }) }]];
  }));
}

const ids = new Set();
const browserChatEndpoints = new Set(['/v1/chat/completions', '/v1/responses', '/v1/messages']);
const providers = verified('providers/index.json').map(({ id, file }) => {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || ids.has(id) || !/^[a-z0-9][a-z0-9_-]*\.json$/.test(file)) {
    throw new Error(`Invalid catalog entry: ${id}`);
  }
  ids.add(id);
  const { name, description, category, providerCountry, inferenceRegions, urls, apiBaseUrl, chatEndpoints, endpoints, headers } = verified(`providers/${file}`);
  const language = endpoints?.language ?? chatEndpoints;
  const grouped = endpoints?.language === undefined && chatEndpoints !== undefined ? { ...endpoints, language } : endpoints;
  let base;
  // Retain the metadata even when no browser transport can use it.
  if (grouped && apiBaseUrl) {
    const api = new URL(apiBaseUrl);
    if (api.protocol !== 'https:' || api.username || api.password || api.search || api.hash) throw new Error(`Invalid direct API for ${id}.`);
    base = api.href.replace(/\/+$/, '');
  }
  const pricing = base && language?.some(endpoint => browserChatEndpoints.has(endpoint)) ? tokenPricing(id) : undefined;
  return { id, name, description, category, country: providerCountry, regions: inferenceRegions, urls, headers,
    apiBaseUrl: base, endpoints: grouped, tokenPricing: pricing };
});
const forms = formTools.registeredForms(verified('form-registrations.json'), [...files.keys()].filter(file => file.startsWith('forms/')), verified);
const snapshot = JSON.stringify({ sourceManifestSha256: sha256(manifest), providers, forms }, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (snapshot !== readFileSync(output, 'utf8').replace(/\r\n/g, '\n')) throw new Error('The provider directory snapshot is out of date.');
} else {
  writeFileSync(output, snapshot);
}
