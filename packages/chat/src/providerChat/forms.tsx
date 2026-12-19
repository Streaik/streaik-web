import type { ComponentType } from 'react';
import type { ChatProviderId } from './settings';
import type { ProviderFormProps } from './fields';
import { CerebrasChatConfigForm } from './cerebras/CerebrasChatConfigForm';
import { TogetherChatConfigForm } from './together/TogetherChatConfigForm';
import { OpenAIChatConfigForm } from './openai/OpenAIChatConfigForm';
import { AnthropicChatConfigForm } from './anthropic/AnthropicChatConfigForm';
import { GoogleChatConfigForm } from './google/GoogleChatConfigForm';
import type { ShellSkillCatalog } from './openai/ShellSkillPicker';
import { AderraChatForm, DitfaChatForm, SpekoChatForm } from './RouterChatForms';

const forms: Record<Exclude<ChatProviderId, 'openai'>, ComponentType<ProviderFormProps>> = {
  aderra: AderraChatForm,
  ditfa: DitfaChatForm,
  speko: SpekoChatForm,
  cerebras: CerebrasChatConfigForm,
  together: TogetherChatConfigForm,
  anthropic: AnthropicChatConfigForm,
  google: GoogleChatConfigForm,
};

export function ProviderChatForm({ provider, shellSkills, ...props }: ProviderFormProps & { provider: ChatProviderId; shellSkills?: ShellSkillCatalog }) {
  if (provider === 'openai') return <OpenAIChatConfigForm {...props} shellSkills={shellSkills} />;
  const Form = forms[provider];
  return <Form {...props} />;
}
