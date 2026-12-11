import { define, string } from './localToolSpec.ts';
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

export const structureTools = [
  define('local_structure_draft', 'Draft a Responses-format structure with the Structured Output Agent. Does not save it.', {
    prompt: string('Describe the desired fields and types.', { minLength: 1, maxLength: 8000 }),
  }, ['prompt'], async ({ prompt }, { structureAgent, signal }) => {
    if (!structureAgent) throw new Error('The Structured Output Agent is unavailable.');
    return structureAgent('draft', String(prompt), undefined, signal ?? new AbortController().signal);
  }),
  define('local_structure_validate', 'Validate a Responses-format structure without saving it.', {
    format: string('The full Responses text.format object as JSON.', { maxLength: 128 * 1024 }),
  }, ['format'], async ({ format }) => {
    const result = await checkStructureJson(String(format));
    return { valid: !!result.format, errors: result.errors };
  }),
];
