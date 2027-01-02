import type { ComponentType } from 'react';
import type { CatalogModel } from '@streaik/gateway';
import type { ChatProviderId } from './settings';
import type { ProviderFormProps } from './fields';
import { CerebrasChatConfigForm } from './cerebras/CerebrasChatConfigForm';
import { TogetherChatConfigForm } from './together/TogetherChatConfigForm';
import { OpenAIChatConfigForm } from './openai/OpenAIChatConfigForm';
import { OpenRouterChatConfigForm } from './OpenRouterChatConfigForm';
import { OpenAIAudioChatForm } from './openai/OpenAIAudioChatForm';
import { AnthropicChatConfigForm } from './anthropic/AnthropicChatConfigForm';
import { GoogleChatConfigForm } from './google/GoogleChatConfigForm';
import { PerplexityAgentForm } from './PerplexityAgentForm';
import type { ShellSkillCatalog } from './openai/ShellSkillPicker';
import { AderraChatForm, DitfaChatForm, SpekoChatForm, ThauraChatForm } from './RouterChatForms';
import { commonProviderForm } from '../providerForms';
import type { FormSchema } from '../providerForms';
import { ProviderSchemaEditor } from '../ProviderSchemaEditor';
import { AbliterationChatForm } from './AbliterationChatForm';

type ChatFormProps = ProviderFormProps & { shellSkills?: ShellSkillCatalog; catalog: readonly CatalogModel[] };

const overrides: Partial<Record<string, ComponentType<ChatFormProps & { schema: FormSchema }>>> = {
  'forms/abliteration/language.json': AbliterationChatForm,
  'forms/abliteration/language/route/v1/messages.json': props => <AbliterationChatForm {...props} messages />,
  'forms/openai/language.json': OpenAIChatConfigForm,
  'forms/openrouter/language.json': OpenRouterChatConfigForm,
  'forms/openai/language/model/gpt-audio-1.5.json': OpenAIAudioChatForm,
  'forms/aderra/language.json': AderraChatForm,
  'forms/ditfa/language.json': DitfaChatForm,
  'forms/speko/language.json': SpekoChatForm,
  'forms/thaura/language.json': ThauraChatForm,
  'forms/cerebras/language.json': CerebrasChatConfigForm,
  'forms/together/language.json': TogetherChatConfigForm,
  'forms/anthropic/language.json': AnthropicChatConfigForm,
  'forms/google/language.json': GoogleChatConfigForm,
  'forms/perplexity/language/tag/agent.json': PerplexityAgentForm,
};

export function ProviderChatForm({ provider, route, ...props }: ChatFormProps & { provider: ChatProviderId; route: string }) {
  const form = commonProviderForm(props.models, 'language', route);
  if (!form || form.provider !== provider) return null;
  const Override = overrides[form.id];
  return Override ? <Override {...props} schema={form.schema} /> : <ProviderSchemaEditor key={form.id} schema={form.schema} {...props} />;
}
