import { define, string } from './localToolSpec.ts';
import type { Property } from './localToolSpec.ts';
import { structureRoleId } from './structure.ts';
import type { StructureFormat } from './structure.ts';
import { runTextAppAgent } from './textAppAgents.ts';
import type { TextAppRequest } from './textAppAgents.ts';

export type StructureAgent = (action: 'draft' | 'review', prompt: string, current: unknown, signal: AbortSignal)
  => Promise<{ format?: StructureFormat; review?: string }>;

export function createStructureAgent(request: TextAppRequest): StructureAgent {
  return async (action, prompt, current, signal) => {
    const text = await runTextAppAgent(structureRoleId, request, JSON.stringify({ action, prompt, current }), signal);
    signal.throwIfAborted();
    if (!text) throw new Error('No AI result.');
    if (action === 'review') return { review: text };
    const { format, errors } = await checkStructureJson(text.replace(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/i, '$1'));
    if (!format) throw new Error(errors.join('\n'));
    return { format };
  };
}

async function checkStructureJson(text: string) {
  const { validateStructure } = await import('./structureValidation.ts');
  try {
    const checked = validateStructure(JSON.parse(text));
    return checked.valid ? { format: checked.format, errors: [] } : { errors: checked.errors };
  } catch { return { errors: ['Invalid JSON.'] }; }
}

const structureFields = {
  name: string('Name of the structure: 1–64 ASCII letters, digits, underscores or hyphens.', { minLength: 1, maxLength: 64 }),
  description: string('A short description of what the structure is for.'),
  schema: { type: 'object', description: 'Generate the JSON Schema as an object, not a JSON string. Use an object root and only internal references.' },
  strict: { type: 'boolean', description: 'Enable strict output. Set additionalProperties to false and require all properties on each object; use null for optional values.' },
} satisfies Record<string, Property>;
const requiredFields = ['name', 'description', 'schema'];

async function checkToolStructure({ name, description, schema, strict }: Record<string, unknown>) {
  const format = { type: 'json_schema', name, description, schema, strict };
  if (JSON.stringify(format).length > 128 * 1024) return { valid: false as const, errors: ['The structure is too large.'] };
  const { validateStructure } = await import('./structureValidation.ts');
  return validateStructure(format);
}

export const structureTools = [
  define('local_structure_create', 'When the user asks to create or save a structure, generate its schema, validate it, and save a new item to the user’s Structure library.',
    structureFields, requiredFields, async (input, { saveStructure, signal }) => {
      if (!saveStructure) throw new Error('The Structure library is unavailable.');
      const result = await checkToolStructure(input);
      if (!result.valid) throw new Error(result.errors.join('\n'));
      signal?.throwIfAborted();
      const { id, format: { name, description } } = await saveStructure(result.format);
      return { success: true, id, name, description };
    }),
  define('local_structure_validate', 'Validate a structure without saving it.', structureFields, requiredFields, async input => {
    const result = await checkToolStructure(input);
    return { valid: result.valid, errors: result.valid ? [] : result.errors };
  }),
];
