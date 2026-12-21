import assert from 'node:assert/strict';
import test from 'node:test';
import { createGateway, readModelCatalog, realtimeProtocolForModel, supportsRealtimeSpeech } from '../packages/gateway/src/index.ts';
import { createCatalogSearch } from '../packages/chat/src/catalogSearch.ts';
import { resolvePickerSelection } from '../packages/chat/src/modelSelection.ts';

const realtime = 'openai/gpt-realtime-2.1-mini/cedar';
const live = 'openai/gpt-live-1.2/luciernaga';

test('OpenAI voice aliases retain separate catalog types and participate in search and voice filtering', async () => {
  const catalog = readModelCatalog({ data: [
    { id: 'openai/gpt-realtime-2.1-mini', type: 'audio', tags: ['realtime'] },
    { id: realtime, name: 'GPT Realtime · Cedar', type: 'audio', tags: ['realtime', 'voice'] },
    { id: realtime, name: 'GPT Realtime · Cedar', type: 'speech', tags: ['realtime', 'voice'] },
    { id: live, name: 'GPT Live · Luciérnaga', type: 'audio', tags: ['realtime', 'video', 'voice'] },
  ] });
  const base = catalog.find(model => model.id === 'openai/gpt-realtime-2.1-mini');
  const chat = catalog.find(model => model.id === realtime && model.type === 'audio');
  const speech = catalog.find(model => model.id === realtime && model.type === 'speech');
  const camera = catalog.find(model => model.id === live);
  assert.equal(realtimeProtocolForModel(chat), 'realtime');
  assert.equal(realtimeProtocolForModel(camera), 'live');
  assert.deepEqual(catalog.filter(supportsRealtimeSpeech), [speech]);
  assert.deepEqual(resolvePickerSelection(catalog, [realtime], false, false, [base.id]).selected, [base]);
  const search = await createCatalogSearch(catalog.map(model => ({ title: model.name, text: model.id })));
  assert.deepEqual((await search('luciérnaga')).map(index => catalog[index].id), [live]);
});

test('Web voice setup preserves public aliases for the gateway and binds the startup voice', async () => {
  const requests = [];
  const gateway = createGateway(new URL('https://gateway.test/'), () => ({}), async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return url.endsWith('/v1/live/sessions') ? Response.json({ transport: { type: 'webrtc', sdp: 'live-answer' } })
      : Response.json({ sdp: 'realtime-answer' });
  });
  const signal = new AbortController().signal;
  const session = { audio: { output: { voice: 'marin', speed: 1.1 } } };
  assert.equal(await gateway.negotiateVoice(realtime, session, 'offer', undefined, signal), 'realtime-answer');
  assert.equal(await gateway.negotiateVoice(live, { audio: { output: { voice: { id: 'voice_custom' } } } }, 'offer', undefined, signal), 'live-answer');
  assert.equal(await gateway.negotiateVoice('openai/gpt-live-1.2', { audio: { output: { voice: { id: 'voice_custom' } } } }, 'offer', undefined, signal), 'live-answer');
  assert.equal(requests[0].url, `https://gateway.test/api/realtime/session/${realtime}`);
  assert.deepEqual(requests[0].body.sessionConfig.providerOptions.openai.audio.output, { voice: 'cedar', speed: 1.1 });
  assert.deepEqual(requests[1].body.session, { model: live, store: false, audio: { output: { voice: 'luciernaga' } } });
  assert.deepEqual(requests[2].body.session.audio.output.voice, { id: 'voice_custom' });
  assert.equal(session.audio.output.voice, 'marin');
});
