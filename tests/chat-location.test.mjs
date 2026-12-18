import assert from 'node:assert/strict';
import test from 'node:test';
import { chatLocation, launchQuery, modelLaunchHref, rootModelPath, withoutLaunchPrompt } from '../packages/chat/src/chatLocation.ts';

const catalogModel = (id, type, tags = []) => ({ id, type, tags, name: id, provider: id.split('/')[0] });

test('launch URLs encode full IDs and choose a workspace by capability', () => {
  const models = [
    [catalogModel('openai/gpt-4.1-mini', 'language'), '/'],
    [catalogModel('openrouter/vendor/image+variant', 'image'), '/images'],
    [catalogModel('google/veo-3.1-generate', 'video'), '/videos'],
    [catalogModel('openai/gpt-4o-mini-tts', 'speech'), '/speech'],
    [catalogModel('openai/gpt-transcribe', 'transcription', ['realtime', 'transcription-file', 'transcription-file-stream']), '/transcriptions'],
    [catalogModel('fixture/valmiki', 'transcription'), '/transcriptions'],
    [catalogModel('openai/gpt-realtime', 'audio', ['realtime']), '/'],
  ];
  for (const [model, expected] of models) {
    const url = new URL(modelLaunchHref(model), 'https://example.test');
    assert.equal(url.pathname, expected);
    assert.equal(url.searchParams.get('model'), model.id);
    assert.equal(rootModelPath([model], model.id), expected);
  }
  const language = models[0][0];
  assert.equal(rootModelPath([{ ...language, type: 'image' }, language], language.id), '/');
  assert.equal(rootModelPath([language], 'missing'), undefined);
  assert.equal(modelLaunchHref(catalogModel('openai/text-embedding-3-small', 'embedding')), undefined);
});

test('launch queries are scoped to workspaces, and consumption removes only q', () => {
  const search = '?model=openai%2Fgpt-4.1-mini&q=Caf%C3%A9+%2B+tea%3F%0AYes%21&q=ignored&tag=one&tag=two';
  assert.deepEqual(launchQuery(chatLocation('/'), search), { modelId: 'openai/gpt-4.1-mini', prompt: 'Café + tea?\nYes!' });
  assert.deepEqual(launchQuery(chatLocation('/videos'), '?q=hello'), { prompt: 'hello', modelId: undefined });
  assert.equal(launchQuery(chatLocation('/models'), search), undefined);
  assert.equal(launchQuery(chatLocation('/c/example'), search), undefined);
  assert.equal(launchQuery(chatLocation('/'), '?q=+++&model='), undefined);
  assert.equal(withoutLaunchPrompt(search), 'model=openai%2Fgpt-4.1-mini&tag=one&tag=two');
});
