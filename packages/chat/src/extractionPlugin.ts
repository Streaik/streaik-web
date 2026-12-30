import type { ExtractionField, Gateway } from '@streaik/gateway';
import { asDataUrl, attachmentByteLimit } from './chatAttachments.ts';
import { localLibraryBlob } from './fileLibrary.ts';
import { mediaTypeForFile } from './fileMediaTypes.ts';
import { extractFileText } from './fileText.ts';
import { define, string } from './localToolSpec.ts';
import { isJsonObject } from './structure.ts';
import type { JsonSchema } from './structure.ts';

export const extractionPluginId = 'extraction';

function incompatible(path: string, reason: string): never {
  throw new Error(`Incompatible extraction Structure at ${path}: ${reason}.`);
}

function checkKeys(schema: JsonSchema, path: string, allowed: string[]) {
  for (const key of Object.keys(schema)) {
    if (!['type', 'title', 'description', '$comment', ...allowed].includes(key)) incompatible(path, `unsupported ${key}`);
  }
}

function fieldOf(schema: unknown, path: string, item = false): ExtractionField {
  if (!isJsonObject(schema)) incompatible(path, 'expected a property schema');
  if (schema.description !== undefined && typeof schema.description !== 'string') incompatible(path, 'invalid description');
  const instructions = typeof schema.description === 'string' ? schema.description : undefined;
  const description = instructions === undefined ? {} : { instructions };
  const union = schema.anyOf ?? schema.oneOf;
  if (!item && Array.isArray(union) && union.length === 2) {
    checkKeys(schema, path, [schema.anyOf ? 'anyOf' : 'oneOf']);
    const index = union.findIndex(option => isJsonObject(option) && option.type === 'null' && Object.keys(option).length === 1);
    if (index < 0 || schema.type !== undefined) incompatible(path, 'only a single nullable type is supported');
    return { ...fieldOf(union[1 - index], path), ...description };
  }
  let type = schema.type;
  if (!item && Array.isArray(type) && type.length === 2 && type.includes('null')) type = type.find(t => t !== 'null');
  if (type === 'string') {
    checkKeys(schema, path, ['format']);
    switch (schema.format) {
      case undefined: return { type: 'text', ...description };
      case 'date': return { type: 'date', ...description };
      case 'time': return { type: 'time', ...description };
      case 'date-time': return { type: 'datetime', ...description };
      default: incompatible(path, `unsupported string format ${schema.format}`);
    }
  }
  if (type === 'integer' || type === 'number') {
    checkKeys(schema, path, ['multipleOf']);
    if (schema.multipleOf !== undefined && typeof schema.multipleOf !== 'number') incompatible(path, 'invalid multipleOf');
    const decimals = schema.multipleOf === undefined ? undefined : [1, .1, .01, .001, .0001, .00001, .000001].indexOf(schema.multipleOf);
    if (decimals === -1) incompatible(path, 'unsupported multipleOf');
    return { type: 'number', ...description, ...(type === 'integer' && { integer: true }), ...(decimals !== undefined && { decimals }) };
  }
  if (type === 'array' && !item) {
    checkKeys(schema, path, ['items']);
    const entry = fieldOf(schema.items, `${path}/items`, true);
    if (entry.type !== 'text' && entry.type !== 'date' && entry.type !== 'number') incompatible(path, 'unsupported list item type');
    const hint = [instructions, entry.instructions].filter(Boolean).join(' ');
    return { type: 'list', items: entry.type, ...(hint && { instructions: hint }),
      ...(entry.type === 'number' && entry.integer && { integer: true }),
      ...(entry.type === 'number' && entry.decimals !== undefined && { decimals: entry.decimals }) };
  }
  incompatible(path, 'expected a supported scalar or homogeneous list');
}

export function extractionFields(schema: JsonSchema): Record<string, ExtractionField> {
  checkKeys(schema, '/', ['$schema', 'properties', 'required', 'additionalProperties']);
  if (schema.type !== 'object' || !isJsonObject(schema.properties) || !Object.keys(schema.properties).length
    || schema.additionalProperties !== undefined && schema.additionalProperties !== false)
    incompatible('/', 'expected a nonempty object with fixed properties');
  const properties = schema.properties;
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(id => !Object.hasOwn(properties, id))))
    incompatible('/', 'invalid required properties');
  return Object.fromEntries(Object.entries(properties).map(([id, value]) => [id, fieldOf(value, `/properties/${id}`)]));
}

function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validValue(field: ExtractionField, value: unknown) {
  if (value === null) return true;
  const type = field.type === 'list' ? field.items : field.type;
  const scalar = (item: unknown) => {
    if (type === 'date') return calendarDate(item);
    if (type === 'number' || type === 'duration') return typeof item === 'number' && Number.isFinite(item)
      && (type !== 'duration' || item >= 0) && (!('integer' in field) || !field.integer || Number.isInteger(item))
      && (!('decimals' in field) || field.decimals === undefined || Number(item.toFixed(field.decimals)) === item);
    return typeof item === 'string';
  };
  return field.type === 'list' ? Array.isArray(value) && value.every(scalar) : scalar(value);
}

function flatValues(result: unknown, fields: Record<string, ExtractionField>) {
  const answers = isJsonObject(result) && result.answers;
  if (!isJsonObject(answers) || Object.keys(answers).length !== Object.keys(fields).length) throw new Error('Incomplete extraction response.');
  return Object.fromEntries(Object.entries(fields).map(([id, field]) => {
    const answer = answers[id];
    if (isJsonObject(answer) && answer.type === 'refusal') throw new Error(`Extraction refused for ${id}.`);
    if (!Object.hasOwn(answers, id) || !isJsonObject(answer) || answer.type !== field.type || !Object.hasOwn(answer, 'value')
      || !validValue(field, answer.value))
      throw new Error(`Invalid extraction answer for ${id}.`);
    return [id, answer.value];
  }));
}

export const extractionTools = [
  define('extract_file', 'Extract field values from a local file using a saved Structure.', {
    modelId: string('Language model ID including the provider.'),
    structureId: string('Saved Structure ID.'), fileId: string('Local file ID.'),
    referenceDate: string('Reference date (YYYY-MM-DD).'),
    convertToText: { type: 'boolean', description: 'Send locally converted text instead of the file.', default: false },
  }, ['modelId', 'structureId', 'fileId'], async ({ modelId, structureId, fileId, referenceDate, convertToText = false },
    { fileLibrary, extraction, signal }) => {
    if (!fileLibrary || !extraction) throw new Error('Extraction is unavailable.');
    if (referenceDate !== undefined && !calendarDate(referenceDate)) throw new Error('Invalid reference date.');
    const structure = extraction.structures().find(entry => entry.id === structureId);
    if (!structure) throw new Error('Structure not found.');
    const fields = extractionFields(structure.format.schema);
    const file = await fileLibrary.read(fileId as string);
    if (!file) throw new Error('File not found.');
    const blob = await localLibraryBlob(file, signal);
    if (!blob) throw new Error('This file has no local content.');
    const mediaType = mediaTypeForFile(file.mediaType || blob.type, file.name);
    let state: Parameters<Gateway['extract']>[2];
    if (convertToText) {
      const converted = await extractFileText(blob, mediaType, { signal, ocr: true, maxChars: attachmentByteLimit });
      if (!converted?.text.trim() || converted.truncated) throw new Error('The complete document could not be converted to text.');
      state = [{ type: 'text', text: converted.text }];
    } else {
      const url = await asDataUrl(blob, mediaType);
      state = [{ type: 'file', filename: file.name, mediaType, data: { type: 'data', data: url.slice(url.indexOf(',') + 1) } }];
    }
    signal?.throwIfAborted();
    const result = await extraction.extract(modelId as string, fields, state, referenceDate, signal);
    signal?.throwIfAborted();
    return flatValues(result, fields);
  }),
];
