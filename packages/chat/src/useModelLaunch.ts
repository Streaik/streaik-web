import { useEffect, useState } from 'react';
import type { CatalogModel } from '@streaik/gateway';
import type { launchQuery } from './chatLocation';
import { resolvePickerSelection } from './modelSelection';

export type ModelLaunch = NonNullable<ReturnType<typeof launchQuery>> & {
  key: string;
  claimPrompt: () => boolean;
};

export function useModelPickerSelection<T extends CatalogModel>(catalog: readonly T[], multiple: boolean, showVoiceModels: boolean,
  defaultIds?: readonly string[], launch?: ModelLaunch, initialIds?: string[]) {
  const [selection, setSelection] = useState<{ key?: string; ids?: string[] }>({});
  const current = launch?.modelId && launch.key !== selection.key ? { key: launch.key, ids: [launch.modelId] } : selection;
  const { models, selected, replacementIds } = resolvePickerSelection(catalog, current.ids ?? initialIds, multiple, showVoiceModels, defaultIds);
  if (replacementIds) setSelection({ ...current, ids: replacementIds });
  else if (current !== selection) setSelection(current);
  return { models, selected, setSelectedIds: (ids: string[] | undefined) => setSelection(ids === undefined ? {} : { ...current, ids }) };
}

export const unavailableLinkedModel = 'The linked model is not available on this page or with this route.';
export const noLinkedPromptModel = 'Choose a model to send the linked prompt.';
export const linkedPromptNeedsInput = 'The linked prompt was not run because this model needs audio input.';

export function linkedModelMissing(launch: ModelLaunch | undefined, models: readonly { id: string }[]) {
  return !!launch?.modelId && !models.some(model => model.id === launch.modelId);
}

export function linkedPromptModelIssue(launch: ModelLaunch | undefined, selected: readonly { id: string }[]) {
  if (launch?.modelId && (selected.length !== 1 || selected[0].id !== launch.modelId)) return unavailableLinkedModel;
  if (!selected.length) return noLinkedPromptModel;
}

export function useLaunchPrompt(launch: ModelLaunch | undefined, ready: boolean, run: (prompt: string) => void, blocked?: string,
  keepDraft?: (prompt: string) => void) {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const prompt = launch?.prompt;
    if (!prompt || !ready) return;
    let current = true;
    // Let mount/cleanup settle before claiming a prompt, including Strict Mode's effect replay.
    queueMicrotask(() => {
      if (!current || !launch.claimPrompt()) return;
      setNotice(blocked ?? '');
      if (blocked) keepDraft?.(prompt);
      else run(prompt);
    });
    return () => { current = false; };
  }, [launch, ready, run, blocked, keepDraft]);
  return notice;
}
