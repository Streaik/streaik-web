import type { CatalogModel, Gateway } from '@streaik/gateway';
import type { McpTool } from './mcp.ts';
import type { Conversation } from './conversations.ts';
import type { SearchConversationText } from './conversationSearch.ts';
import type { LocalSkill } from './skillBundles.ts';
import type { AgentEntry, LocalAgentStore } from './agentCatalog.ts';
import type { AgentDefinition } from './agentDefinition.ts';
import type { EditableFileLibrary, FileToolLibrary } from './fileLibrary.ts';
import type { CaptureMarkdown, EditorFiles } from './fileEditor.ts';
import type { GeolocationResult } from './chatGeolocation.ts';
import type { ContentStorage } from './contentStorage.ts';
import type { Structure, StructureFormat } from './structure.ts';

export type ToolDefinition = Pick<McpTool, 'description' | 'inputSchema' | 'outputSchema'> & { name: string };
export type SkillEditorStore = {
  read: () => readonly LocalSkill[];
  update: (change: (skills: LocalSkill[]) => LocalSkill[]) => Promise<void>;
  readFile: (name: string) => Promise<Blob>;
};
export type PluginContext = {
  saveStructure?: (format: StructureFormat) => Promise<Structure>;
  extraction?: { structures: () => readonly Structure[]; extract: Gateway['extract'] };
  catalog: readonly CatalogModel[]; history: readonly Conversation[];
  signal?: AbortSignal;
  searchConversationText?: SearchConversationText;
  activeConversationId?: string;
  deleteConversation?: (id: string) => Promise<void>;
  searchSkills?: (query: string, limit: number) => Promise<Record<string, unknown>>;
  skillEditor?: SkillEditorStore;
  agentEditor?: LocalAgentStore;
  agentRuntime?: {
    read: () => readonly AgentEntry[];
    run: (definition: AgentDefinition, input: string) => Promise<Record<string, unknown>>;
  };
  transcriptFiles?: EditableFileLibrary;
  transcriptSpeech?: { generate: Gateway['generateSpeech']; library: ContentStorage['speech']; catalog: readonly CatalogModel[] };
  fileLibrary?: FileToolLibrary;
  editorFiles?: EditorFiles;
  memoryScope?: string;
  captureMarkdown?: CaptureMarkdown;
  readLocation?: () => Promise<GeolocationResult | undefined>;
  searchTools?: (goal: unknown) => Promise<ToolDefinition[]>;
  searchResources?: (serverId: unknown, query: unknown) => Promise<Record<string, unknown>>;
};
export type Property = { type: 'string'; description: string; enum?: string[]; minLength?: number; maxLength?: number }
  | { type: 'integer' | 'number'; description: string; minimum?: number }
  | { type: 'boolean'; description: string; default?: boolean }
  | { type: 'array'; description: string; minItems: number; maxItems: number; items: { type: 'integer' } }
  | { type: 'object'; description: string };
export type LocalToolSpec = {
  definition: ToolDefinition;
  run: (input: Record<string, unknown>, context: PluginContext) => Record<string, unknown> | Promise<Record<string, unknown>>;
};

export function define(name: string, description: string, properties: Record<string, Property>, required: string[] | undefined,
  run: LocalToolSpec['run']): LocalToolSpec {
  return { definition: { name, description, inputSchema: { type: 'object', properties, additionalProperties: false, ...(required && { required }) } }, run };
}

export const string = (description: string, constraints?: { minLength?: number; maxLength?: number }): Property =>
  ({ type: 'string', description, ...constraints });
