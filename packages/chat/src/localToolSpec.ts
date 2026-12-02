import type { CatalogModel } from '@streaik/gateway';
import type { McpTool } from './mcp.ts';
import type { Conversation } from './conversations.ts';
import type { SearchConversationText } from './conversationSearch.ts';
import type { LocalSkill } from './skillBundles.ts';

export type ToolDefinition = Pick<McpTool, 'name' | 'description' | 'inputSchema'>;
export type SkillEditorStore = {
  read: () => readonly LocalSkill[];
  update: (change: (skills: LocalSkill[]) => LocalSkill[]) => Promise<void>;
  readFile: (name: string) => Promise<Blob>;
};
export type PluginContext = {
  catalog: readonly CatalogModel[]; history: readonly Conversation[];
  searchConversationText?: SearchConversationText;
  deleteConversation?: (id: string) => Promise<void>;
  searchSkills?: (query: string, limit: number) => Promise<Record<string, unknown>>;
  skillEditor?: SkillEditorStore;
  searchTools?: (goal: unknown) => Promise<ToolDefinition[]>;
  searchResources?: (serverId: unknown, query: unknown) => Promise<Record<string, unknown>>;
};
export type Property = { type: 'string'; description: string; enum?: string[]; minLength?: number; maxLength?: number }
  | { type: 'integer' | 'number'; description: string }
  | { type: 'object'; additionalProperties: { type: 'string' } };
export type LocalToolSpec = {
  definition: ToolDefinition;
  run: (input: Record<string, unknown>, context: PluginContext) => Record<string, unknown> | Promise<Record<string, unknown>>;
};

export function define(name: string, description: string, properties: Record<string, Property>, required: string[] | undefined,
  run: LocalToolSpec['run']): LocalToolSpec {
  return { definition: { name, description, inputSchema: { type: 'object', properties, ...(required && { required }) } }, run };
}

export const string = (description: string, constraints?: { minLength?: number; maxLength?: number }): Property =>
  ({ type: 'string', description, ...constraints });
