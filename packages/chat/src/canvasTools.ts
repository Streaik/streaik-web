import { editTextFile } from './fileEditor.ts';
import { define, string } from './localToolSpec.ts';
import type { LocalToolSpec, Property } from './localToolSpec.ts';

const path = string('Exact Markdown file name in Files. The .md extension is optional. Use / to list Markdown files when reading.', { maxLength: 160 });
const text = (description: string) => string(description, { minLength: 0, maxLength: 64_000 });
const canvas = (action: string, command: string, description: string, fields: Record<string, Property>, required: string[]): LocalToolSpec =>
  define(`local_canvas_${action}`, description, { path, ...fields }, ['path', ...required], async (input, { editorFiles, signal }) => {
    if (!editorFiles) throw new Error('The editable Files library is unavailable.');
    const view_range = input.start_line === undefined && input.end_line === undefined ? undefined : [input.start_line ?? 1, input.end_line ?? -1];
    return { text: await editTextFile(editorFiles, { ...input, command, view_range }, 'canvas', signal) };
  });

export const canvasTools = [
  canvas('read', 'view', 'Read a Markdown file with line numbers, or list the editable Markdown files.', {
    start_line: { type: 'integer', minimum: 1, description: 'First line to read (1-based).' },
    end_line: { type: 'integer', minimum: -1, description: 'Last line to read (inclusive), or -1 to read to the end.' },
  }, []),
  canvas('create', 'create', 'Create a new Markdown file in Files. Does not overwrite an existing file.', {
    file_text: text('Full Markdown content.'),
  }, ['file_text']),
  canvas('insert', 'insert', 'Insert Markdown after a line in an existing file.', {
    insert_line: { type: 'integer', minimum: 0, description: 'Insert after this line number, or use 0 to prepend.' },
    insert_text: text('Markdown to insert.'),
  }, ['insert_line', 'insert_text']),
  canvas('replace', 'str_replace', 'Replace one exact occurrence of text in a Markdown file.', {
    old_str: string('Exact text to replace. It must occur once.', { maxLength: 64_000 }),
    new_str: text('Replacement text. Use an empty string to remove the match.'),
  }, ['old_str', 'new_str']),
] as const;

const canvasNames = new Set(canvasTools.map(spec => spec.definition.name));
export const isCanvasTool = (name: string) => canvasNames.has(name);
export const canvasModelSupported = (model: string | undefined) => !!model && !/^(openai|anthropic)\//i.test(model);
