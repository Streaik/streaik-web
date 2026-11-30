import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { csvFence } from './csvReply.ts';
import type { OutputAttachment } from './outputAttachments.ts';
import { utf8Base64 } from './toolResources.ts';

type SourcePosition = { start: { line: number; offset?: number }; end: { line: number; offset?: number } };
type MarkdownNode = {
  type: string; lang?: string | null; value?: string; position?: SourcePosition; children?: readonly MarkdownNode[];
};

// CommonMark permits unclosed fences at EOF. Keep these as plain code, even while streaming.
export function closedFenceStart(markdown: string, position?: SourcePosition) {
  if (!position || position.start.line === position.end.line) return;
  const { start: { offset: start }, end: { offset: end } } = position;
  if (start === undefined || end === undefined) return;
  const opening = markdown.slice(start, end).match(/^(?:`{3,}|~{3,})/u)?.[0];
  const closingLine = Math.max(markdown.lastIndexOf('\n', end - 1), markdown.lastIndexOf('\r', end - 1)) + 1;
  const closing = markdown.slice(closingLine, end).match(/^[\t >]*(`{3,}|~{3,})[\t ]*$/u)?.[1];
  if (opening && closing?.[0] === opening[0] && closing.length >= opening.length) return start;
}

const parser = unified().use(remarkParse).use(remarkGfm).freeze();

function* csvBlocks(node: MarkdownNode, markdown: string): Generator<{ offset: number; source: string }> {
  if (node.type === 'code' && node.lang === csvFence && node.value) {
    const offset = closedFenceStart(markdown, node.position);
    // Match react-markdown's code text, including the final line break.
    if (offset !== undefined) yield { offset, source: `${node.value}\n` };
  }
  for (const child of node.children ?? []) yield* csvBlocks(child, markdown);
}

export function csvPreviewAttachments(messageId: string, groups: readonly { start: number; text: string }[],
  existing?: readonly OutputAttachment[]) {
  const filenames = new Map<number, ReadonlyMap<number, string>>();
  const files: OutputAttachment[] = [];
  const usedNames = new Set(existing?.map(file => file.name.toLowerCase()));
  let serial = 0;
  for (const { start, text } of groups) {
    if (!text.includes('```') && !text.includes('~~~')) continue;
    const names = new Map<number, string>();
    for (const { offset, source } of csvBlocks(parser.parse(text), text)) {
      let name: string;
      do { name = ++serial === 1 ? 'data.csv' : `data-${serial}.csv`; } while (usedNames.has(name));
      names.set(offset, name);
      files.push({ id: `${messageId}:csv:${start}:${offset}`, name, mediaType: 'text/csv',
        url: `data:text/csv;charset=utf-8;base64,${utf8Base64(source)}` });
    }
    if (names.size) filenames.set(start, names);
  }
  return { filenames, files };
}
