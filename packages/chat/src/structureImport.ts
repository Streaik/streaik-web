import { withTextArchive } from './fileArchiveText.ts';
import { isJsonObject } from './structure.ts';
import type { StructureFormat } from './structure.ts';
import { validateStructure } from './structureValidation.ts';

export type StructureImportError = { file: string; reason: string };
type ImportResult = { file: string; format: StructureFormat } | StructureImportError;

const invalidJson = 'Invalid JSON.';
const unsupported = 'Expected a JSON Schema format.';
const jsonLimit = 8 * 1024 * 1024;
const zipLimit = 24 * 1024 * 1024;

function filenameName(filename: string) {
  return filename.replace(/\.json$/i, '').trim().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'structure';
}

export function parseStructureFile(source: string, file: string): ImportResult {
  let data: unknown;
  try { data = JSON.parse(source); }
  catch { return { file, reason: invalidJson }; }
  if (!isJsonObject(data)) return { file, reason: unsupported };

  let payload: unknown;
  if (data.type === 'object') {
    // AI Happey's export writes the schema itself, using the saved name as the filename.
    payload = { schema: data, description: data.description };
  } else if (typeof data.name === 'string' && typeof data.json_schema === 'string' && data.type === undefined) {
    // Older AI Happey records kept the schema as JSON text and the name as a label.
    try { payload = { name: filenameName(data.name), schema: JSON.parse(data.json_schema) }; }
    catch { return { file, reason: invalidJson }; }
  } else {
    const textFormat = isJsonObject(data.text) ? data.text.format : undefined;
    const outputFormat = isJsonObject(data.output_config) ? data.output_config.format : undefined;
    const format = data.type === 'json_schema' ? data
      : textFormat ?? data.response_format ?? outputFormat ?? data.output_format ?? data.format;
    if (!isJsonObject(format) || format.type !== 'json_schema') return { file, reason: unsupported };
    // Chat Completions nests the metadata; Responses and Messages v1 put it beside the schema.
    payload = Object.hasOwn(format, 'json_schema') ? format.json_schema : format;
  }
  if (!isJsonObject(payload)) return { file, reason: unsupported };

  const { name = filenameName(file.split('/').at(-1) ?? file), schema, description, strict } = payload;
  const result = validateStructure({ type: 'json_schema', name, schema, description, strict });
  return result.valid ? { file, format: result.format } : { file, reason: result.errors[0] ?? 'Invalid JSON Schema.' };
}

export async function readStructureFile(file: File, signal: AbortSignal): Promise<ImportResult[]> {
  const isZip = /\.zip$/i.test(file.name);
  if (!file.size || file.size > (isZip ? zipLimit : jsonLimit)) return [{ file: file.name, reason: 'The file is empty or too large.' }];
  try {
    signal.throwIfAborted();
    if (!isZip) {
      const source = await file.text();
      signal.throwIfAborted();
      return [parseStructureFile(source, file.name)];
    }
    return await withTextArchive(file, signal, async archive => {
      // A full AI Happey export also contains unrelated app data. Read only its Structure folder.
      const fullExport = [...archive.keys()].some(path => path.startsWith('structuredOutputs/'));
      const results: ImportResult[] = [];
      for (const [path, read] of archive) {
        if (!/\.json$/i.test(path) || (fullExport ? !path.startsWith('structuredOutputs/') : path.includes('/'))) continue;
        const label = `${file.name}/${path}`;
        try {
          const source = await (await read()).text();
          signal.throwIfAborted();
          results.push(parseStructureFile(source, label));
        } catch {
          signal.throwIfAborted();
          results.push({ file: label, reason: 'Could not read the file.' });
        }
      }
      return results.length ? results : [{ file: file.name, reason: 'No structure files found in the archive.' }];
    });
  } catch {
    signal.throwIfAborted();
    return [{ file: file.name, reason: 'Could not read the file.' }];
  }
}
