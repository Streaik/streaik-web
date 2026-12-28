import type { ComponentType } from 'react';
import type { ChatProviderId } from './settings';
import type { ProviderFormProps } from './fields';
import { CerebrasChatConfigForm } from './cerebras/CerebrasChatConfigForm';
import { TogetherChatConfigForm } from './together/TogetherChatConfigForm';
import { OpenAIChatConfigForm } from './openai/OpenAIChatConfigForm';
import { OpenAIAudioChatForm } from './openai/OpenAIAudioChatForm';
import { AnthropicChatConfigForm } from './anthropic/AnthropicChatConfigForm';
import { GoogleChatConfigForm } from './google/GoogleChatConfigForm';
import type { ShellSkillCatalog } from './openai/ShellSkillPicker';
import { AderraChatForm, DitfaChatForm, SpekoChatForm, ThauraChatForm } from './RouterChatForms';
import { commonProviderForm } from '../providerForms';
import { ProviderSchemaEditor } from '../ProviderSchemaEditor';
import { AbliterationChatForm } from './AbliterationChatForm';

const overrides: Partial<Record<string, ComponentType<ProviderFormProps & { shellSkills?: ShellSkillCatalog }>>> = {
  'forms/abliteration/language.json': AbliterationChatForm,
  'forms/abliteration/language/route/v1/messages.json': props => <AbliterationChatForm {...props} messages />,
  'forms/openai/language.json': OpenAIChatConfigForm,
  'forms/openai/language/model/gpt-audio-1.5.json': OpenAIAudioChatForm,
  'forms/aderra/language.json': AderraChatForm,
  'forms/ditfa/language.json': DitfaChatForm,
  'forms/speko/language.json': SpekoChatForm,
  'forms/thaura/language.json': ThauraChatForm,
  'forms/cerebras/language.json': CerebrasChatConfigForm,
  'forms/together/language.json': TogetherChatConfigForm,
  'forms/anthropic/language.json': AnthropicChatConfigForm,
  'forms/google/language.json': GoogleChatConfigForm,
};

export function ProviderChatForm({ provider, route, ...props }: ProviderFormProps & { provider: ChatProviderId; route: string; shellSkills?: ShellSkillCatalog }) {
  const form = commonProviderForm(props.models, 'language', route);
  if (!form || form.provider !== provider) return null;
  const Override = overrides[form.id];
  return Override ? <Override {...props} /> : <ProviderSchemaEditor key={form.id} schema={form.schema} {...props} />;
}
