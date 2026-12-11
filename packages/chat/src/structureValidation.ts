import Ajv from 'ajv';
import Ajv2019 from 'ajv/dist/2019.js';
import Ajv2020 from 'ajv/dist/2020.js';
import { isJsonObject } from './structure.ts';
import type { JsonSchema, StructureFormat } from './structure.ts';

// Reuse AI Happey's object-root and dialect-aware AJV meta-schema validation.
// Don't compile or execute user-provided schemas or fetch external references.
const options = { allErrors: true, strict: false, validateFormats: false, allowUnionTypes: true } as const;
const draft7 = new Ajv(options);
const draft2019 = new Ajv2019(options);
const draft2020 = new Ajv2020(options);

function visitSchema(schema: JsonSchema, path: string, strict: boolean, errors: string[]) {
  for (const key of ['$ref', '$recursiveRef', '$dynamicRef']) {
    const ref = schema[key];
    if (typeof ref === 'string' && !ref.startsWith('#')) errors.push(`${path}: ${key} must be internal.`);
  }
  if (strict && (schema.type === 'object' || Array.isArray(schema.type) && schema.type.includes('object'))) {
    if (schema.additionalProperties !== false) errors.push(`${path}: additionalProperties must be false in strict mode.`);
    const keys = isJsonObject(schema.properties) ? Object.keys(schema.properties) : [];
    const required = Array.isArray(schema.required) ? schema.required : [];
    if (keys.length !== required.length || keys.some(key => !required.includes(key)))
      errors.push(`${path}: required must list every property in strict mode.`);
  }
  const visit = (value: unknown, key: string) => {
    if (isJsonObject(value)) visitSchema(value, `${path === '/' ? '' : path}/${key}`, strict, errors);
  };
  for (const key of ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies']) {
    const map = schema[key];
    if (isJsonObject(map)) for (const [name, child] of Object.entries(map)) visit(child, `${key}/${name}`);
  }
  for (const key of ['items', 'additionalItems', 'contains', 'additionalProperties', 'unevaluatedItems',
    'unevaluatedProperties', 'propertyNames', 'not', 'if', 'then', 'else', 'prefixItems', 'allOf', 'anyOf', 'oneOf']) {
    const child = schema[key];
    if (Array.isArray(child)) child.forEach((value, i) => visit(value, `${key}/${i}`));
    else visit(child, key);
  }
}

type Validation = { valid: true; format: StructureFormat } | { valid: false; errors: string[] };

export function validateStructure(value: unknown): Validation {
  const invalid = (...errors: string[]): Validation => ({ valid: false, errors });
  if (!isJsonObject(value) || value.type !== 'json_schema') return invalid('Expected a JSON Schema format.');
  const { name, schema, description, strict } = value;
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(name))
    return invalid('Name must contain 1–64 letters, digits, underscores or hyphens.');
  if (description !== undefined && typeof description !== 'string' || strict !== undefined && typeof strict !== 'boolean')
    return invalid('Invalid description or strict setting.');
  if (!isJsonObject(schema) || schema.type !== 'object') return invalid('The root schema must have type object.');
  const dialect = typeof schema.$schema === 'string' ? schema.$schema : '';
  const validator = dialect.includes('2020-12') ? draft2020 : dialect.includes('2019-09') ? draft2019 : draft7;
  try {
    if (!validator.validateSchema(schema)) return invalid(...(validator.errors ?? [])
      .map(error => `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`));
    const errors: string[] = [];
    if (strict && schema.anyOf !== undefined) errors.push('/: anyOf is not supported at the root in strict mode.');
    visitSchema(schema, '/', strict === true, errors);
    if (errors.length) return invalid(...errors);
  } catch (error) {
    return invalid(error instanceof Error ? error.message : 'Invalid JSON Schema.');
  }
  return { valid: true, format: { type: 'json_schema', name, schema,
    ...(description !== undefined ? { description } : {}), ...(strict !== undefined ? { strict } : {}) } };
}
