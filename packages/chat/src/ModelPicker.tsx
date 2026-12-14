import { isVoiceCatalogModel } from '@streaik/gateway';
import type { CatalogModel, ChatModel } from '@streaik/gateway';
import { Select } from '@streaik/themes';
import type { SelectOption } from '@streaik/themes';
import { providerName } from './aiCatalog';
import { SelectionFavorites } from './FavoriteButton';
import { modelFavoriteKey } from './favorites';
import { useAppTranslation } from './i18n';
import { useProviderFilters } from './ProviderFilters';
import { visibleProviderChoices } from './providerSelection';
import type { MediaProviderType } from './providerSelection';

export type ModelFavorites = { keys: ReadonlySet<string>; onToggle: (key: string) => void; container: HTMLElement | null };

export function ModelSelectionFavorites({ selected, favorites }: { selected: readonly ChatModel[]; favorites: ModelFavorites }) {
  return <SelectionFavorites kind="models" favorites={favorites.keys} onToggle={favorites.onToggle} container={favorites.container}
    items={selected.map(model => ({ key: modelFavoriteKey(model), name: model.name, detail: model.id }))} />;
}

function modelOptions(models: readonly CatalogModel[], favoritesLabel: string, favorites?: ReadonlySet<string>) {
  const providers = new Map<string, CatalogModel[]>();
  for (const model of models) {
    const group = providers.get(model.provider);
    if (group) group.push(model);
    else providers.set(model.provider, [model]);
  }
  const starred: SelectOption[] = [];
  const favoritesGroup = { id: 'favorites', label: favoritesLabel };
  const other = [...providers].flatMap(([provider, models]) => {
    const group = { id: `provider:${provider}`, label: providerName(provider) };
    return models.sort((a, b) => a.created === b.created ? 0 : (b.created ?? -Infinity) - (a.created ?? -Infinity))
      .flatMap(model => {
        const row = { value: model.id, label: model.name, group };
        if (!favorites?.has(modelFavoriteKey(model))) return [row];
        starred.push({ ...row, group: favoritesGroup });
        return [];
      });
  });
  return [...starred, ...other];
}

function modelSummary(selected: readonly string[], choices: readonly ChatModel[]) {
  if (selected.length < 2) return;
  const withoutProvider = (id: string) => id.slice(id.indexOf('/') + 1);
  const ids = new Set(choices.map(({ id }) => id));
  const counts = new Map<string, number>();
  for (const id of ids) {
    const short = withoutProvider(id);
    counts.set(short, (counts.get(short) ?? 0) + 1);
  }
  return selected.map(id => {
    const short = withoutProvider(id);
    // A nested ID without its prefix can also match another model's full ID.
    return counts.get(short) === 1 && !ids.has(short) ? short : id;
  }).join(', ');
}

export function ModelPicker({ models, selected, providerType, multiple, clearable = multiple, loading, disabled, onChange, favorites }: {
  models: readonly CatalogModel[]; selected: readonly ChatModel[]; providerType: 'chat' | MediaProviderType; multiple: boolean;
  clearable?: boolean; loading?: boolean; disabled?: boolean; onChange: (ids: string[]) => void; favorites?: ModelFavorites;
}) {
  const { t } = useAppTranslation();
  const { enabled } = useProviderFilters();
  const values = selected.map(({ id }) => id);
  const choices = visibleProviderChoices(models, values, model =>
    !enabled(providerType === 'chat' ? isVoiceCatalogModel(model) ? 'realtime' : 'language' : providerType, model.provider));
  const picker = {
    label: t('Model'), disabled: disabled || !choices.length,
    placeholder: t(choices.length ? multiple ? 'Select models' : 'Select a model' : loading ? 'Loading models…' : 'No model available'),
    search: { label: t('Search models'), placeholder: t('Search models…'), emptyMessage: t('No matching models.'), allowDeselect: true,
      clearLabel: clearable ? t('Clear model selection') : undefined },
    options: modelOptions(choices, t('Favorites'), favorites?.keys),
  };
  return <>
    {multiple ? <Select {...picker} multiple value={values} onValueChange={onChange}
      className={values.length > 1 ? 'chat-model-summary' : undefined} selectionSummary={modelSummary(values, choices)} />
      : <Select {...picker} value={values[0] ?? ''} onValueChange={id => onChange(id ? [id] : [])} />}
    {favorites && <ModelSelectionFavorites selected={selected} favorites={favorites} />}
  </>;
}
