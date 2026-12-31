import directory from './provider-directory.json' with { type: 'json' };

export type FormSurface = 'language' | 'image' | 'speech' | 'transcription' | 'video' | 'audio';
export type FormContext = { provider: string; type: FormSurface; route: string; model?: string; tags?: readonly string[] };
export type FormSchema = {
  title?: string; type?: string | readonly string[]; $ref?: string;
  properties?: Readonly<Record<string, FormSchema>>; definitions?: Readonly<Record<string, FormSchema>>;
  enum?: readonly unknown[]; const?: unknown; readOnly?: boolean;
  minimum?: number; maximum?: number; minLength?: number; maxLength?: number; pattern?: string;
  oneOf?: readonly FormSchema[]; anyOf?: readonly FormSchema[]; allOf?: readonly FormSchema[]; if?: FormSchema;
};
type RegisteredForm = {
  id: string; provider: string; type: FormSurface; routes: readonly string[]; models?: readonly string[];
  modelPrefixes?: readonly string[]; tag?: string; priority: number; schema: FormSchema;
};
const forms: readonly RegisteredForm[] = directory.forms as unknown as RegisteredForm[];

// Use the catalog's language groups rather than keeping a second list of speakers in the client.
export function soynadeSpeakers(schema: FormSchema, language: unknown) {
  return schema.definitions?.[language === 'fr' || language === 'en' ? language : 'west']?.enum;
}

export function resolveProviderForm({ provider, type, route, model, tags = [] }: FormContext) {
  if (!route || (model && !model.startsWith(`${provider}/`))) return;
  let winner: RegisteredForm | undefined;
  let ambiguous = false;
  for (const form of forms) {
    if (form.provider !== provider || form.type !== type || !form.routes.includes(route) ||
        (form.tag && !tags.includes(form.tag)) || ((form.models || form.modelPrefixes) &&
        !(model && (form.models?.includes(model) || form.modelPrefixes?.some(prefix => model.startsWith(prefix)))))) continue;
    if (!winner || form.priority > winner.priority) { winner = form; ambiguous = false; }
    else if (form.priority === winner.priority) ambiguous = true;
  }
  if (ambiguous) throw new Error(`Ambiguous provider form for ${provider}/${type}/${route}`);
  return winner;
}

export function commonProviderForm(models: readonly { provider: string; id: string; tags?: readonly string[] }[], type: FormSurface, route: string) {
  const resolved = models.map(({ provider, id, tags }) => resolveProviderForm({ provider, type, route, model: id, tags }));
  const first = resolved[0];
  return first && resolved.every(form => form?.id === first.id) ? first : undefined;
}
