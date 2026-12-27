import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Locator, Page, WebSocketRoute } from '@playwright/test';
import { iconResponse, openAiFavicon } from './icon-fixtures';
import { selectKeyProvider } from './provider-key-picker';
import { selectDropdown } from './settings-dropdown';

const batchModel = 'openai/gpt-4o-transcribe';
const liveModel = 'openai/gpt-realtime-transcribe';
const googleModel = 'google/gemini-3.5-transcribe-live';
const googleSocket = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const deepgramModel = 'deepgram/nova-3';
const deepgramSocket = 'wss://api.deepgram.com/v1/listen?model=nova-3';
const assemblyAIModel = 'assemblyai/assemblyai-stt-3-7-realtime';
const assemblyAISocket = 'wss://streaming.assemblyai.com/v3/ws?sample_rate=16000&speech_model=assemblyai-stt-3-7-realtime';
const file = { name: 'interview.wav', mimeType: 'audio/wav', buffer: Buffer.from('audio fixture') };
const start = (page: Page) => page.getByRole('button', { name: 'Real-time', exact: true });
const stop = (page: Page) => page.getByRole('button', { name: 'Stop Real-time', exact: true });
const cancelLive = (page: Page) => page.getByRole('button', { name: 'Cancel real-time transcription', exact: true });
const mute = (page: Page) => page.getByRole('button', { name: 'Mute microphone', exact: true });
const unmute = (page: Page) => page.getByRole('button', { name: 'Unmute microphone', exact: true });
const preview = (page: Page) => page.getByRole('article', { name: 'Streaming transcript' });

test('Speechall sends PCM directly and replaces the unsaved live snapshot', async ({ page }) => {
  const model = 'speechall/assemblyai.universal-3-5-pro';
  const url = 'wss://api.speechall.com/v1/transcribe?model=assemblyai.universal-3-5-pro&language=en&output_format=json';
  await mockAudio(page);
  const frames: (string | Buffer)[] = [];
  let connection: WebSocketRoute | undefined;
  let leases = 0;
  await page.route(`**/gateway/api/realtime/token/${model}`, route => route.fulfill({ json: {
    url, token: `speechall-lease-${++leases}`, expiresAt: Math.floor(Date.now() / 1000) + 60,
  } }));
  await page.routeWebSocket(target => target.href === url, ws => { connection = ws; ws.onMessage(frame => frames.push(frame)); });
  await openTranscriptions(page, 'Speechall', [{ id: model, type: 'transcription', tags: ['realtime'] }]);
  await page.evaluate(() => {
    const Native = WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (String(url).startsWith('wss://api.speechall.com/'))
          document.documentElement.dataset.speechallProtocols = JSON.stringify(protocols);
      }
    };
  });
  await chooseModel(page, model);
  await start(page).click();
  await expect(mute(page)).toBeVisible();
  await expect.poll(() => frames.length).toBeGreaterThan(0);
  expect(Buffer.isBuffer(frames[0]) && frames[0].length).toBe(3200);
  await expect(page.locator('html')).toHaveAttribute('data-speechall-protocols', '["speechall.streaming.v1","sa-stream.speechall-lease-1"]');
  connection!.send('{"text":"first wording"}');
  await expect(preview(page)).toContainText('first wording');
  connection!.send('{"type":"status"}');
  connection!.send('revised wording');
  await expect(preview(page)).toContainText('revised wording');
  await expect(preview(page)).not.toContainText('first wording');
  await stop(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect(preview(page)).toContainText('revised wording');
  expect(frames.every(Buffer.isBuffer)).toBe(true);
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Finished', exact: true }).getByRole('article')).toHaveCount(0);

  await start(page).click();
  await expect(mute(page)).toBeVisible();
  expect(leases).toBe(2);
  await connection!.close({ code: 1011 });
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect(page.getByText('Speechall microphone transcription disconnected or failed.')).toBeVisible();
});

test('Speechall chat dictation inserts the latest snapshot only on Stop', async ({ page }) => {
  const model = 'speechall/assemblyai.universal-3-5-pro';
  const url = 'wss://api.speechall.com/v1/transcribe?model=assemblyai.universal-3-5-pro&language=en&output_format=json';
  await mockAudio(page);
  let connection: WebSocketRoute | undefined;
  let chatRequests = 0;
  await page.route('**/gateway/api/chat', async route => { chatRequests++; await route.abort(); });
  await page.route(`**/gateway/api/realtime/token/${model}`, route => route.fulfill({ json: {
    url, token: 'speechall-lease', expiresAt: Math.floor(Date.now() / 1000) + 60,
  } }));
  await page.routeWebSocket(target => target.href === url, ws => { connection = ws; });
  await connectFixture(page, 'Speechall', [...composerCatalog, { id: model, type: 'transcription', tags: ['realtime'] }]);
  await saveFixtureKey(page, 'OpenAI');
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('article', { name: 'TranscriptionAgent', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByRole('tab', { name: 'Models', exact: true }).click();
  await editor.getByRole('button', { name: 'Add model', exact: true }).click();
  await editor.getByRole('option', { name: /universal-3-5-pro/ }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const composer = chatComposer(page), input = composer.getByRole('textbox');
  await input.fill('Draft');
  await dictateButton(composer).click();
  await expect(stopDictate(composer)).toBeVisible();
  connection!.send('{"text":"discard this"}');
  await expect(input).toHaveValue('Draft discard this');
  await connection!.close({ code: 1011 });
  await expect(input).toHaveValue('Draft');
  await dictateButton(composer).click();
  await expect(stopDictate(composer)).toBeVisible();
  connection!.send('{"text":"old wording"}');
  await expect(input).toHaveValue('Draft old wording');
  connection!.send('{"text":"new wording"}');
  await expect(input).toHaveValue('Draft new wording');
  await stopDictate(composer).click();
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('Draft new wording');
  expect(chatRequests).toBe(0);
});

async function expectIconOnly(control: Locator) {
  await expect(control).toHaveText('');
  await expect(control.locator('svg')).toBeVisible();
}

type FixtureModel = { id: string; type: string; tags?: string[]; pricing?: { input: string; output: string } };
async function connectFixture(page: Page, provider: string, models: FixtureModel[]) {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: models } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
  await page.goto('/');
  await saveFixtureKey(page, provider);
}

async function saveFixtureKey(page: Page, provider: string) {
  const dialog = await appSettings(page, 'API keys');
  await dialog.getByRole('button', { name: 'Add API key' }).click();
  await selectKeyProvider(dialog, provider);
  await dialog.getByLabel('API key', { exact: true }).fill('fixture-provider-key');
  const region = ({ AssemblyAI: 'us', Gladia: 'eu', Speechmatics: 'eu1' } as Record<string, string>)[provider];
  if (region) await dialog.getByLabel('Region', { exact: true }).fill(region);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('Provider key saved.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
}

async function appSettings(page: Page, tab: string) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tab', { name: tab, exact: true }).click();
  return dialog;
}

async function openTranscriptions(page: Page, provider = 'OpenAI', models: FixtureModel[] = [
  { id: batchModel, type: 'transcription', tags: [] }, { id: liveModel, type: 'transcription', tags: ['realtime'] },
]) {
  await connectFixture(page, provider, models);
  await page.getByRole('button', { name: 'Transcriptions', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Transcriptions', exact: true })).toBeVisible();
  if (models.some(({ id }) => id === batchModel)) await chooseModel(page, batchModel);
}

async function chooseRoute(page: Page, path: string) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Route', exact: true }).hover();
  await page.getByRole('menuitemradio', { name: path, exact: true }).click();
}

const modelPicker = (page: Page) => page.getByRole('button', { name: 'Model', exact: true });
async function chooseModel(page: Page, model: string) {
  await modelPicker(page).click();
  await page.getByRole('option', { name: model.split('/').at(-1), exact: true }).click();
}

const transcriptionComposer = (page: Page) => page.getByRole('form', { name: 'Transcription composer' });
const transcriptionSettingsButton = (page: Page) => transcriptionComposer(page).getByRole('button', { name: 'Transcription settings', exact: true });
async function transcriptionSettings(page: Page) {
  await transcriptionSettingsButton(page).click();
  return page.getByRole('dialog', { name: 'Settings', exact: true });
}

test('a discovered SonexLabs transcription model uploads through the existing BYOK route', async ({ page }) => {
  const model = 'sonexlabs/valmiki';
  await page.route('**/gateway/api/transcriptions', async route => {
    expect(await route.request().headerValue('x-sonexlabs-key')).toBe('fixture-provider-key');
    expect(route.request().postDataJSON()).toMatchObject({ model, mediaType: 'audio/wav' });
    await route.fulfill({ json: { text: 'Valmiki transcript', durationInSeconds: 1.25, segments: [] } });
  });
  await openTranscriptions(page, 'SonexLabs', [{ id: model, type: 'transcription' }]);
  await chooseModel(page, model);
  const composer = transcriptionComposer(page);
  await composer.locator('input[type=file]').setInputFiles(file);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Valmiki transcript', { exact: true })).toBeVisible();
  await expect(start(page)).toBeDisabled();
});

test('batch timestamps persist separately from native and streaming transcription settings', { tag: '@provider-forms' }, async ({ page }) => {
  await openTranscriptions(page);
  let dialog = await transcriptionSettings(page);
  await expect(dialog.getByRole('tab', { name: 'OpenAI', selected: true })).toBeVisible();
  await expect(dialog.getByText('Native options', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: 'General', exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Response format')).toHaveCount(0);
  await expect(dialog.getByRole('switch', { name: 'Split large audio files' })).toHaveCount(0);
  await dialog.getByLabel('Transcription prompt').fill('Spell Streaik exactly.');
  await dialog.getByRole('tab', { name: 'General', exact: true }).click();
  const general = dialog.getByRole('tabpanel', { name: 'General', exact: true });
  await expect(general.getByRole('heading', { name: 'Timestamps', exact: true })).toBeVisible();
  await expect(general.getByRole('switch').nth(0)).toHaveAccessibleName('Words');
  await expect(general.getByRole('switch').nth(1)).toHaveAccessibleName('Segments');
  await general.getByRole('switch', { name: 'Words', exact: true }).check();
  await general.getByRole('switch', { name: 'Segments', exact: true }).check();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  dialog = await transcriptionSettings(page);
  await dialog.getByRole('tab', { name: 'General', exact: true }).click();
  await expect(dialog.getByRole('switch', { name: 'Words', exact: true })).toBeChecked();
  await expect(dialog.getByRole('switch', { name: 'Segments', exact: true })).toBeChecked();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await chooseRoute(page, '/api/transcriptions/stream');
  dialog = await transcriptionSettings(page);
  await expect(dialog.getByRole('tab', { name: 'OpenAI', selected: true })).toBeVisible();
  await expect(dialog.getByRole('tab', { name: 'General', exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel('Transcription prompt')).toHaveValue('Spell Streaik exactly.');
  await expect(dialog.getByLabel('Response format')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await chooseRoute(page, '/v1/audio/transcriptions');
  dialog = await transcriptionSettings(page);
  await expect(dialog.getByRole('tab', { name: 'General', selected: true })).toBeVisible();
  await expect(dialog.getByRole('tab', { name: 'OpenAI' })).toHaveCount(0);
  await dialog.getByLabel('Response format').selectOption('text');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await page.route('**/gateway/v1/audio/transcriptions', async route => {
    expect(route.request().postData()).toMatch(/name="response_format"\r\n\r\ntext/);
    expect(route.request().postData()).toContain('Spell Streaik exactly.');
    await route.fulfill({ contentType: 'text/plain', body: 'Plain text transcript' });
  });
  const composer = transcriptionComposer(page);
  await composer.locator('input[type=file]').setInputFiles(file);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Plain text transcript', { exact: true })).toBeVisible();
});

test('batch General is available without a provider form; other routes are unchanged', { tag: '@provider-forms' }, async ({ page }) => {
  const googleBatchModel = 'google/gemini-2.5-flash';
  const modelWithoutForm = 'openrouter/transcription-model';
  await openTranscriptions(page, 'Google', [
    { id: googleBatchModel, type: 'transcription' },
    { id: googleModel, type: 'transcription', tags: ['realtime'] },
    { id: modelWithoutForm, type: 'transcription' },
  ]);
  const button = transcriptionSettingsButton(page);
  await expect(button).toBeDisabled();
  await chooseModel(page, modelWithoutForm);
  const general = await transcriptionSettings(page);
  await expect(general.getByRole('tab', { name: 'General', selected: true })).toBeVisible();
  await expect(general.getByRole('switch', { name: 'Words', exact: true })).toBeVisible();
  await general.getByRole('button', { name: 'Cancel', exact: true }).click();

  await chooseModel(page, googleBatchModel);
  const dialog = await transcriptionSettings(page);
  await expect(dialog.getByRole('heading', { name: 'General', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await chooseRoute(page, '/v1/audio/transcriptions');
  await expect(modelPicker(page)).toContainText('gemini-2.5-flash');
  await expect(button).toBeDisabled();

  await chooseModel(page, googleModel);
  const live = await transcriptionSettings(page);
  await expect(live).toHaveText(/Language codes/);
  await live.getByRole('button', { name: 'Cancel', exact: true }).click();
  await chooseRoute(page, '/api/transcriptions');
  await chooseModel(page, modelWithoutForm);
  const preferences = await appSettings(page, 'General');
  await selectDropdown(page, preferences.getByRole('combobox', { name: 'Language', exact: true }), 'Nederlands');
  await page.getByRole('dialog', { name: 'Instellingen', exact: true }).getByRole('button', { name: 'Sluiten', exact: true }).click();
  await page.getByRole('button', { name: 'Transcriptie-instellingen', exact: true }).click();
  const dutch = page.getByRole('dialog', { name: 'Instellingen', exact: true });
  await expect(dutch.getByRole('heading', { name: 'Tijdstempels', exact: true })).toBeVisible();
  await expect(dutch.getByRole('switch').nth(0)).toHaveAccessibleName('Woorden');
  await expect(dutch.getByRole('switch').nth(1)).toHaveAccessibleName('Segmenten');
});

test('settings split a 100 MB WAV in the browser and save one merged transcript', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    let count = 0;
    window.fetch = async (input, init) => {
      if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname !== '/gateway/api/transcriptions') return fetchOriginal(input, init);
      const body = JSON.parse(String(init?.body));
      if (body.mediaType !== 'audio/wav' || atob(body.audio).length > 10 * 1024 * 1024) throw new Error('Unexpected chunk size or encoding');
      document.documentElement.dataset.chunks = String(++count);
      return Response.json({ text: count === 1 ? 'First shared phrase' : `shared phrase part ${count} shared phrase`, segments: [],
        providerMetadata: { openai: { diagnostic: `native-source-${count}` } } });
    };
  });
  await openTranscriptions(page);
  const settings = await appSettings(page, 'Transcriptions');
  await expect(settings.getByRole('switch', { name: 'Split large audio files' })).toBeChecked();
  const overlap = settings.getByRole('slider', { name: 'Chunk overlap', exact: true });
  const maxChunkSize = settings.getByRole('slider', { name: 'Max chunk size', exact: true });
  await expect(overlap).toHaveAttribute('aria-valuetext', '5 s');
  await expect(maxChunkSize).toHaveAttribute('aria-valuetext', '15 MB');
  await expect(settings.getByText('5 s', { exact: true })).toBeVisible();
  await expect(settings.getByText('15 MB', { exact: true })).toBeVisible();
  await settings.getByRole('switch', { name: 'Split large audio files' }).uncheck();
  await expect(maxChunkSize).toBeDisabled();
  await settings.getByRole('switch', { name: 'Split large audio files' }).check();
  await maxChunkSize.fill('10');
  await expect(settings.getByText('10 MB', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Transcriptions', exact: true })).toBeVisible();
  const persisted = await appSettings(page, 'Transcriptions');
  await expect(persisted.getByRole('slider', { name: 'Max chunk size', exact: true })).toHaveValue('10');
  await persisted.getByRole('button', { name: 'Close', exact: true }).click();
  await saveFixtureKey(page, 'OpenAI');
  await expect(modelPicker(page)).toContainText('gpt-4o-transcribe');
  const composer = transcriptionComposer(page);
  await composer.locator('input[type=file]').evaluate(input => {
    const size = 100 * 1024 * 1024;
    const wav = new DataView(new ArrayBuffer(44));
    wav.setUint32(0, 0x52494646); wav.setUint32(4, size - 8, true);
    wav.setUint32(8, 0x57415645); wav.setUint32(12, 0x666d7420); wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true); wav.setUint16(22, 1, true); wav.setUint32(24, 48000, true);
    wav.setUint32(28, 96000, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
    wav.setUint32(36, 0x64617461); wav.setUint32(40, size - 44, true);
    const transfer = new DataTransfer();
    transfer.items.add(new File([wav.buffer, new Uint8Array(size - 44)], 'long-meeting.wav', { type: 'audio/wav' }));
    (input as HTMLInputElement).files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('First shared phrase part 2 shared phrase part 3 shared phrase part 4 shared phrase', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('html')).toHaveAttribute('data-chunks', '4');
  await expect(page.getByRole('article').getByRole('heading', { name: /gpt-4o-transcribe$/ })).toHaveCount(1);
  await page.getByRole('button', { name: 'Details: long-meeting.wav', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Transcriptions', exact: true });
  await details.getByRole('tab', { name: 'Sources', exact: true }).click();
  const sources = details.getByRole('tabpanel', { name: 'Sources', exact: true });
  await sources.getByRole('searchbox', { name: 'Search JSON' }).fill('native-source-4');
  await expect(sources.getByRole('treeitem', { name: /native-source-4/ })).toBeVisible();
});

const composerModel = 'openai/gpt-transcribe';
const composerCatalog = [
  { id: 'openai/gpt-6.1-terra', type: 'language' },
  { id: 'openai/gpt-image-2.6-sunburst', type: 'image' },
  { id: 'google/gemini-omni-1.2-flash', type: 'video' },
];
const chatComposer = (page: Page) => page.getByRole('form', { name: 'Message composer' });
const dictateButton = (composer: Locator) => composer.getByRole('button', { name: 'Dictate', exact: true });
const stopDictate = (composer: Locator) => composer.getByRole('button', { name: 'Stop Dictate', exact: true });

test('composer dictation requires an assigned agent and an available configured model', async ({ page }) => {
  const catalog = [{ id: batchModel, type: 'transcription', tags: [] }];
  await connectFixture(page, 'OpenAI', catalog);
  const dictate = dictateButton(chatComposer(page));
  const refresh = page.getByRole('button', { name: 'Refresh models' });
  await expect(refresh).toBeVisible();
  await expect(dictate).toBeDisabled(); // A different transcription model is not an implicit default.
  catalog.push({ id: composerModel, type: 'transcription', tags: [] });
  await refresh.click();
  await expect(dictate).toBeEnabled();
  const settings = await appSettings(page, 'Agents');
  await settings.getByRole('combobox', { name: 'Create a transcription', exact: true }).click();
  await settings.getByRole('option', { name: 'None', exact: true }).click();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dictate).toBeDisabled();
  const chatSettings = await appSettings(page, 'Chat');
  await chatSettings.getByRole('switch', { name: 'Dictate', exact: true }).uncheck();
  await chatSettings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dictate).toHaveCount(0);
});

test('recorded composer dictation streams only after Stop and preserves the prompt in Chat, Images, and Videos', async ({ page }) => {
  await mockAudio(page);
  await watchRecordedAudio(page);
  await page.addInitScript(() => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (path !== '/gateway/api/transcriptions/stream') return nativeFetch(input, init);
      const { model, audio, inputAudioFormat } = JSON.parse(String(init?.body));
      document.documentElement.dataset.dictationRequest = JSON.stringify({ model, bytes: atob(audio).length, format: inputAudioFormat.type });
      const body = new ReadableStream({ start(controller) {
        const send = (event: object) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        send({ type: 'transcript-delta', delta: 'Interim words' });
        window.addEventListener('fixture-dictation-finish', event => {
          send(event instanceof CustomEvent && event.detail ? { type: 'error' } : { type: 'finish', text: 'Final words.' });
          controller.close();
        }, { once: true });
      } });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    };
  });
  await connectFixture(page, 'OpenAI', [...composerCatalog, { id: composerModel, type: 'transcription', tags: [] }]);
  let unexpectedRequests = 0;
  await page.route(/\/gateway\/(api\/(chat|images?|videos?|transcriptions)|v1\/(images\/generations|videos|audio\/transcriptions))$/, route => {
    unexpectedRequests++; return route.abort();
  });
  await chatComposer(page).locator('input[type="file"]').setInputFiles({ name: 'context.txt', mimeType: 'text/plain', buffer: Buffer.from('context') });
  for (const [view, name] of [[undefined, 'Message composer'], ['Images', 'Image composer'], ['Videos', 'Video composer']] as const) {
    if (view) await page.getByRole('button', { name: view, exact: true }).click();
    await page.evaluate(() => {
      delete document.documentElement.dataset.dictationRequest;
      delete document.documentElement.dataset.audioRecorded;
    });
    const composer = page.getByRole('form', { name });
    const input = composer.getByRole('textbox');
    const send = composer.getByRole('button', { name: 'Send', exact: true });
    await input.fill('Existing draft');
    await expect(send).toBeEnabled();
    await expectIconOnly(dictateButton(composer));
    await dictateButton(composer).click();
    await expect(page.locator('html')).toHaveAttribute('data-track', 'active');
    await expect(input).not.toBeEditable();
    await expect(send).toBeDisabled();
    await input.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-audio-recorded', 'yes');
    expect(await page.locator('html').getAttribute('data-dictation-request')).toBeNull();
    await stopDictate(composer).click();
    await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
    await expect(input).toHaveValue('Existing draft Interim words');
    await expect(input).not.toBeEditable();
    await expect(send).toBeDisabled();
    const request = JSON.parse((await page.locator('html').getAttribute('data-dictation-request'))!);
    expect(request).toEqual({
      model: composerModel, bytes: expect.any(Number), format: expect.stringMatching(/^audio\/(webm|mp4|ogg)$/),
    });
    expect(request.bytes).toBeGreaterThan(0);
    await page.evaluate(() => window.dispatchEvent(new Event('fixture-dictation-finish')));
    await expect(input).toHaveValue('Existing draft Final words.');
    await expect(input).toBeEditable();
    await expect(send).toBeEnabled();
    if (!view) await expect(composer.getByText('context.txt', { exact: true })).toBeVisible();
  }
  const video = page.getByRole('form', { name: 'Video composer' });
  await page.evaluate(() => { delete document.documentElement.dataset.audioRecorded; });
  await dictateButton(video).click();
  await expect(page.locator('html')).toHaveAttribute('data-audio-recorded', 'yes');
  await stopDictate(video).click();
  const prompt = video.getByRole('textbox');
  await expect(prompt).toHaveValue('Existing draft Final words. Interim words');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-dictation-finish', { detail: 'error' })));
  await expect(video.getByRole('alert')).toHaveText('The transcription stream failed.');
  await expect(prompt).toHaveValue('Existing draft Final words.');
  await expect(prompt).toBeEditable();
  await expect(video.getByRole('button', { name: 'Send' })).toBeEnabled();
  expect(unexpectedRequests).toBe(0);
});

test('composer prefers a configured realtime model, reports failures without retry, and stops capture on navigation', async ({ page }) => {
  const model = 'openai/gpt-live-transcribe';
  await mockAudio(page);
  let tokens = 0, recorded = 0;
  const credentialReady = Promise.withResolvers<void>();
  await page.route('**/gateway/v1/realtime/client_secrets', async route => {
    expect(route.request().postDataJSON().session.audio.input.transcription.model).toBe(model);
    if (++tokens === 2) return route.fulfill({ status: 503 });
    if (tokens === 1) await credentialReady.promise;
    await route.fulfill({ json: { value: 'fixture-ephemeral-secret' } });
  });
  await page.route('**/gateway/api/transcriptions/stream', route => { recorded++; return route.abort(); });
  let sockets = 0;
  let activeSocket: WebSocketRoute;
  const closed = new Set<string>();
  await page.routeWebSocket('wss://api.openai.com/v1/realtime?intent=transcription', socket => {
    activeSocket = socket;
    const id = `live-${++sockets}`;
    let started = false;
    socket.onClose(() => { closed.add(id); });
    socket.onMessage(raw => {
      const { type } = JSON.parse(String(raw));
      const event = (name: string, data = {}) => socket.send(JSON.stringify({ type: name, item_id: id, ...data }));
      if (type === 'input_audio_buffer.append' && !started) {
        started = true;
        event('conversation.item.input_audio_transcription.delta', { delta: 'Live preview' });
      } else if (type === 'input_audio_buffer.commit') {
        event('input_audio_buffer.committed');
        event('conversation.item.input_audio_transcription.completed', { transcript: 'Final realtime.' });
      }
    });
  });
  await connectFixture(page, 'OpenAI', [...composerCatalog, { id: composerModel, type: 'transcription', tags: [] }, { id: model, type: 'transcription', tags: ['realtime'] }]);
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('article', { name: 'TranscriptionAgent', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByRole('tab', { name: 'Models', exact: true }).click();
  await editor.getByRole('button', { name: 'Add model', exact: true }).click();
  await editor.getByRole('option', { name: /gpt-live-transcribe/ }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const composer = chatComposer(page);
  const input = composer.getByRole('textbox');
  await input.fill('Draft');
  await dictateButton(composer).click();
  try {
    const cancel = composer.getByRole('button', { name: 'Cancel dictation', exact: true });
    await expect(cancel).toBeEnabled();
    await expect(cancel).toHaveAttribute('aria-busy', 'true');
    await expect(cancel.locator('.chat-spinner')).toBeVisible();
    await expect(stopDictate(composer)).toHaveCount(0);
    await expect(input).toHaveValue('Draft');
    expect(sockets).toBe(0);
  } finally { credentialReady.resolve(); }
  await expect(input).toHaveValue('Draft Live preview');
  await expectIconOnly(stopDictate(composer));

  let transcript = 'Draft Live preview';
  async function delta(text: string) {
    transcript += text;
    activeSocket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'live-1', delta: text }));
    await expect(input).toHaveValue(transcript);
  }
  const bottomGap = () => input.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  await delta('\nA line of dictated text.'.repeat(15));
  await expect.poll(bottomGap).toBeLessThanOrEqual(1);
  await input.focus();
  await input.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await delta('\nA new line while reading earlier text.');
  await expect.poll(() => input.evaluate(el => el.scrollTop)).toBe(0);
  await expect(input).toBeFocused();
  await input.evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); });
  await delta('\nBack to following the latest text.');
  await expect.poll(bottomGap).toBeLessThanOrEqual(1);

  await stopDictate(composer).click();
  await expect(input).toHaveValue('Draft Final realtime.');
  await expect(input).toBeEditable();
  await expect.poll(() => closed.has('live-1')).toBe(true);

  await dictateButton(composer).click();
  await expect(composer.getByRole('alert')).toBeVisible();
  await expect(input).toHaveValue('Draft Final realtime.');
  await expect(input).toBeEditable();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  expect(tokens).toBe(2);

  await dictateButton(composer).click();
  await expect(input).toHaveValue('Draft Final realtime. Live preview');
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect.poll(() => closed.has('live-2')).toBe(true);
  await page.goBack();
  await expect(input).toHaveValue('Draft Final realtime.');
  await expect(input).toBeEditable();
  expect(recorded).toBe(0);
});

test('composer dictation can use Deepgram live audio and appends the final result after Stop', async ({ page }) => {
  await mockAudio(page);
  await page.route(`**/gateway/api/realtime/token/${deepgramModel}`, route => route.fulfill({ json: {
    url: deepgramSocket, token: 'temporary-deepgram-token', expiresAt: Math.floor(Date.now() / 1000) + 30,
  } }));
  await page.routeWebSocket(/^wss:\/\/api\.deepgram\.com\/v1\/listen\?/, socket => {
    let sent = false;
    const result = (transcript: string, is_final: boolean) => socket.send(JSON.stringify({
      type: 'Results', is_final, start: 0, duration: 1, channel: { alternatives: [{ transcript }] },
    }));
    socket.onMessage(raw => {
      if (typeof raw !== 'string' && !sent) { sent = true; result('Live preview', false); }
      if (typeof raw === 'string' && JSON.parse(raw).type === 'CloseStream') {
        result('Confirmed text.', true);
        socket.send(JSON.stringify({ type: 'Metadata', duration: 1 }));
      }
    });
  });
  await connectFixture(page, 'Deepgram', [...composerCatalog, { id: deepgramModel, type: 'transcription', tags: ['realtime'] }]);
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('article', { name: 'TranscriptionAgent', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByRole('tab', { name: 'Models', exact: true }).click();
  await editor.getByRole('button', { name: 'Add model', exact: true }).click();
  await editor.getByRole('option', { name: /nova-3/ }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const composer = chatComposer(page), input = composer.getByRole('textbox');
  await input.fill('Draft');
  await dictateButton(composer).click();
  await expect(input).toHaveValue('Draft Live preview');
  await stopDictate(composer).click();
  await expect(input).toHaveValue('Draft Confirmed text.');
  await expect(input).toBeEditable();
});

for (const fixture of [
  { provider: 'ElevenLabs', id: 'elevenlabs/scribe_v2_realtime', url: 'wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v2_realtime', token: 'single-use-fixture', body: {} },
  { provider: 'Soniox', id: 'soniox/stt-rt-v6', url: 'wss://stt-rt.soniox.com/transcribe-websocket', token: 'snx_temp_fixture', body: { sessionConfig: { providerOptions: { soniox: { expires_in_seconds: 60 } } } } },
  { provider: 'Mistral', id: 'mistral/voxtral-mini-transcribe-realtime-3-0', url: 'wss://api.mistral.ai/v1/audio/transcriptions/realtime?model=voxtral-mini-transcribe-realtime-3-0', token: 'rt_fixture', body: { sessionConfig: { providerOptions: { mistral: { ttl_seconds: 60 } } } } },
  { provider: 'Speechmatics', id: 'speechmatics/linden-1', url: 'wss://global.rt.speechmatics.com/v2/agent', token: 'fixture.jwt', body: { sessionConfig: { providerOptions: { speechmatics: { ttl: 60, region: 'global' } } } } },
  { provider: 'SmallestAI', id: 'smallestai/pulse-2', url: 'wss://api.smallest.ai/waves/v1/stt/live?model=pulse-2', token: 'wat_fixture', body: { sessionConfig: { providerOptions: { smallestai: { ttl_seconds: 60 } } } } },
  { provider: 'Cartesia', id: 'cartesia/transcription/realtime/auto/ink-2', url: 'wss://api.cartesia.ai/stt/turns/websocket?cartesia_version=2026-08-14&model=ink-2', token: 'fixture-grant', body: { sessionConfig: { providerOptions: { cartesia: { expires_in: 60 } } } } },
]) test(`${fixture.provider} direct WebSocket supplies default-chat dictation`, async ({ page }) => {
  const { provider, id, url, token, body } = fixture;
  const key = id.split('/')[0];
  await mockAudio(page);
  let leases = 0, closed = 0, stopped = 0, frames = 0;
  let disconnect: (() => void) | undefined;
  await page.route(`**/gateway/api/realtime/token/${id}`, async route => {
    expect(await route.request().headerValue(`x-${key}-key`)).toBe('fixture-provider-key');
    expect(route.request().postDataJSON()).toEqual(body);
    const target = ++leases === 2 ? 'wss://invalid.example/' : url;
    await route.fulfill({ json: { token, url: target, expiresAt: Math.floor(Date.now() / 1000) + 60 } });
  });
  await page.route('**/gateway/api/transcriptions/**', () => { throw new Error('Direct dictation must not fall back to file transcription'); });
  await page.routeWebSocket(u => u.href === url || u.href.startsWith(url + (url.includes('?') ? '&' : '?')), socket => {
    const send = (packet: object) => socket.send(JSON.stringify(packet));
    const tokens = (text: string, is_final: boolean) => [{ text, is_final }];
    let previewed = false, started = false;
    disconnect = () => socket.close({ code: 1011 });
    socket.onClose(() => { closed++; });
    if (key === 'elevenlabs') {
      expect(Object.fromEntries(new URL(socket.url()).searchParams)).toEqual({ model_id: 'scribe_v2_realtime', token, audio_format: 'pcm_16000', commit_strategy: 'manual' });
      send({ message_type: 'session_started' });
    }
    if (key === 'mistral') send({ type: 'session.created' });
    if (key === 'speechmatics' || key === 'smallestai' || key === 'cartesia') {
      const target = new URL(socket.url());
      expect(target.searchParams.get(key === 'speechmatics' ? 'jwt' : key === 'smallestai' ? 'api_key' : 'access_token')).toBe(token);
      if (key === 'cartesia') send({ type: 'connected' });
      let sequence = 0;
      const speechSegment = (text: string, final: boolean) => ({ message: final ? 'AddSegment' : 'AddPartialSegment', segment: { transcript: text }, metadata: { start_time: 0, end_time: 1 } });
      socket.onMessage(raw => {
        if (typeof raw !== 'string') {
          expect(raw.byteLength % 2).toBe(0);
          if (key === 'speechmatics') {
            expect(started).toBe(true);
            send({ message: 'AudioAdded', seq_no: ++sequence });
          }
          frames++;
          if (!previewed) send(key === 'speechmatics' ? speechSegment('Live preview', false) : key === 'smallestai'
            ? { type: 'transcription', transcript: 'Live preview' } : { type: 'turn.update', transcript: 'Live preview' });
          previewed = true;
          return;
        }
        const event = JSON.parse(raw);
        if (event.message === 'StartRecognition') {
          expect(event).toMatchObject({ audio_format: { type: 'raw', encoding: 'pcm_s16le', sample_rate: 16000 }, turn_config: { turn_detection_mode: 'vad' } });
          started = true;
          send({ message: 'RecognitionStarted' });
        } else if (event.message === 'EndOfStream') {
          expect(event.last_seq_no).toBe(sequence);
          stopped++;
          send(speechSegment('Confirmed text.', true)); send({ message: 'EndOfTranscript' });
        } else if (event.type === 'close_stream') {
          stopped++;
          send({ type: 'transcription', transcript: 'Confirmed text.', is_final: true, is_last: true });
        } else if (event.type === 'close') {
          stopped++;
          send({ type: 'turn.end', transcript: 'Confirmed text.' }); send({ type: 'done' });
        }
      });
      return;
    }
    socket.onMessage(raw => {
      if (key === 'soniox' && typeof raw !== 'string') {
        expect(started).toBe(true);
        expect(raw.length).toBeGreaterThan(0);
        frames++; if (!previewed) send({ tokens: tokens('Live preview', false) }); previewed = true;
        return;
      }
      if (key === 'soniox' && raw === '') {
        stopped++;
        send({ tokens: tokens('Confirmed text.', true), finished: true, final_audio_proc_ms: 400, total_audio_proc_ms: 420 });
        return;
      }
      const event = JSON.parse(String(raw));
      if (key === 'soniox') {
        expect(event).toEqual({ model: 'stt-rt-v6', audio_format: 'pcm_s16le', sample_rate: 16000, num_channels: 1, enable_endpoint_detection: true });
        started = true;
      } else if (key === 'elevenlabs') {
        expect(event).toMatchObject({ message_type: 'input_audio_chunk', sample_rate: 16000 });
        expect(Buffer.from(event.audio_base_64, 'base64').length).toBeGreaterThan(0);
        if (event.commit) { stopped++; send({ message_type: 'committed_transcript', text: 'Confirmed text.' }); }
        else { frames++; if (!previewed) send({ message_type: 'partial_transcript', text: 'Live preview' }); previewed = true; }
      } else if (event.type === 'session.update') {
        expect(event.session).toEqual({ audio_format: { encoding: 'pcm_s16le', sample_rate: 16000 }, target_streaming_delay_ms: 480 });
        started = true;
        send({ type: 'session.updated', session: event.session });
      } else if (event.type === 'input_audio.append') {
        expect(started).toBe(true);
        expect(Buffer.from(event.audio, 'base64').length).toBeGreaterThan(0);
        frames++;
        if (!previewed) send({ type: 'transcription.text.delta', text: 'Live preview' });
        previewed = true;
      } else if (event.type === 'input_audio.end') {
        stopped++;
        send({ type: 'transcription.done', text: 'Confirmed text.' });
      }
    });
  });
  await connectFixture(page, provider, [...composerCatalog, { id, type: 'transcription', tags: ['realtime'] }]);
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('article', { name: 'TranscriptionAgent', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Agent', exact: true });
  await editor.getByRole('tab', { name: 'Models', exact: true }).click();
  await editor.getByRole('button', { name: 'Add model', exact: true }).click();
  await editor.getByRole('option', { name: new RegExp(id.slice(key.length + 1)) }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const composer = chatComposer(page), input = composer.getByRole('textbox');
  await input.fill('Draft');
  await dictateButton(composer).click();
  await expect(input).toHaveValue('Draft Live preview');
  expect(frames).toBeGreaterThan(0);
  await stopDictate(composer).click();
  await expect(input).toHaveValue('Draft Confirmed text.');
  await expect.poll(() => closed).toBe(1);
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await dictateButton(composer).click();
  await expect(composer.getByRole('alert')).toContainText('valid microphone session credential');
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await dictateButton(composer).click();
  await expect(input).toHaveValue('Draft Confirmed text. Live preview');
  disconnect?.();
  await expect(composer.getByRole('alert')).toContainText('disconnected or failed');
  await expect(input).toHaveValue('Draft Confirmed text.');
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  expect([leases, stopped]).toEqual([3, 1]);
});

test('Real-time follows the transcription picker and explains tagged models without a live adapter', async ({ page }) => {
  const unsupported = 'assemblyai/unsupported';
  await openTranscriptions(page, 'OpenAI', [
    { id: batchModel, type: 'transcription', tags: [] },
    { id: googleModel, type: 'transcription', tags: ['real-time'] },
    { id: unsupported, type: 'transcription', tags: ['realtime'] },
    { id: liveModel, type: 'audio', tags: ['realtime'] },
  ]);
  await expect(modelPicker(page)).toContainText('gpt-4o-transcribe');
  await expect(start(page)).toBeDisabled();
  const reason = 'The selected model does not support real-time transcription.';
  await expect(start(page)).toHaveAccessibleDescription(reason);
  await expect(page.getByText(reason, { exact: true })).toHaveCount(0);
  const trigger = page.getByRole('group', { name: 'Real-time', exact: true });
  const tooltip = page.getByRole('tooltip', { name: reason, exact: true });
  await trigger.hover();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await page.keyboard.press('Tab');
  await trigger.focus();
  await expect(tooltip).toBeVisible();
  await modelPicker(page).click();
  await expect(page.getByRole('option')).toHaveCount(3);
  await expect(page.getByRole('option', { name: 'gemini-3.5-transcribe-live', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'gpt-4o-transcribe', exact: true })).toBeVisible();
  await page.getByRole('option', { name: 'unsupported', exact: true }).click();
  await expect(start(page)).toBeDisabled();
  await expect(start(page)).toHaveAccessibleDescription('This app cannot start a live session for the selected model.');
  await chooseModel(page, googleModel);
  await expect(modelPicker(page)).toContainText('gemini-3.5-transcribe-live');
  await expect(start(page)).toBeEnabled();
  await saveFixtureKey(page, 'Google');
  await expect(page.getByRole('button', { name: 'Dictate', exact: true })).toBeEnabled();
  const composer = page.getByRole('form', { name: 'Transcription composer' });
  await chooseRoute(page, '/api/transcriptions/stream');
  await page.route('**/gateway/api/transcriptions/stream', async route => {
    expect(route.request().postDataJSON().model).toBe(googleModel);
    await route.fulfill({ status: 400, json: { error: { message: 'This model does not accept uploaded audio.' } } });
  });
  await composer.locator('input[type=file]').setInputFiles(file);
  const send = composer.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByText('This model does not accept uploaded audio.')).toBeVisible();
  await chooseModel(page, batchModel);
  await expect(send).toBeEnabled();
  await expect(start(page)).toBeDisabled();
});

test('Deepgram microphone drains confirmed audio after Stop and reports a disconnect without saving interim text', async ({ page }) => {
  await mockAudio(page);
  await page.route(`**/gateway/api/realtime/token/${deepgramModel}`, async route => {
    expect(await route.request().headerValue('x-deepgram-key')).toBe('fixture-provider-key');
    expect(route.request().postDataJSON()).toEqual({});
    await route.fulfill({ json: { url: deepgramSocket, token: 'temporary-deepgram-token', expiresAt: Math.floor(Date.now() / 1000) + 30 } });
  });
  let socket: WebSocketRoute | undefined, bytes = 0, end = '';
  const result = (transcript: string, is_final: boolean, start = 0) => JSON.stringify({
    type: 'Results', is_final, start, duration: 1, channel: { alternatives: [{ transcript }] },
  });
  await page.routeWebSocket(/^wss:\/\/api\.deepgram\.com\/v1\/listen\?/, ws => {
    socket = ws;
    bytes = 0;
    const query = new URL(ws.url()).searchParams;
    expect(query.get('encoding')).toBe('linear16');
    expect(query.get('sample_rate')).toBe('16000');
    expect(query.get('interim_results')).toBe('true');
    expect(query.has('token')).toBe(false);
    ws.onMessage(raw => { if (typeof raw === 'string') end = JSON.parse(raw).type; else bytes += raw.length; });
  });
  await openTranscriptions(page, 'Deepgram', [{ id: deepgramModel, type: 'transcription', tags: ['realtime'] }]);
  await chooseModel(page, deepgramModel);
  await start(page).click();
  await expect.poll(() => bytes).toBeGreaterThan(0);
  socket!.send(result('Unconfirmed draft', false));
  await expect(preview(page)).toContainText('Unconfirmed draft');
  socket!.send(result('First result.', true));
  await expect(preview(page)).not.toContainText('Unconfirmed draft');
  await stop(page).click();
  await expect.poll(() => end).toBe('CloseStream');
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  socket!.send(result('Final result.', true, 1));
  socket!.send(JSON.stringify({ type: 'Metadata', duration: 2 }));
  await expect(start(page)).toBeEnabled();
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: 'First result. Final result.' })).toHaveCount(1);

  const previous = socket;
  await start(page).click();
  await expect.poll(() => socket !== previous && bytes > 0).toBe(true);
  socket!.send(result('Lost connection draft', false));
  await expect(preview(page)).toContainText('Lost connection draft');
  await socket!.close({ code: 1011 });
  await expect(page.getByRole('alert')).toContainText('Deepgram microphone transcription disconnected');
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: 'Lost connection draft' })).toHaveCount(0);
});

test('AssemblyAI waits for Begin, accepts formatted turns through Termination, and cancels setup', async ({ page }) => {
  await mockAudio(page);
  await page.route(`**/gateway/api/realtime/token/${assemblyAIModel}`, async route => {
    expect(await route.request().headerValue('x-assemblyai-key')).toBe('fixture-provider-key');
    expect(await route.request().headerValue('x-assemblyai-region')).toBe('us');
    await route.fulfill({ json: { url: assemblyAISocket, token: 'temporary-assemblyai-token', expiresAt: Math.floor(Date.now() / 1000) + 60 } });
  });
  let socket: WebSocketRoute | undefined, frames = 0, ended = false, closed = false;
  const turn = (transcript: string, extra = {}) => JSON.stringify({ type: 'Turn', turn_order: 0, transcript, ...extra });
  await page.routeWebSocket(/^wss:\/\/streaming\.assemblyai\.com\/v3\/ws\?/, ws => {
    expect(new URL(ws.url()).searchParams.get('token')).toBe('temporary-assemblyai-token');
    socket = ws;
    closed = false;
    ws.onClose(() => { closed = true; });
    ws.onMessage(raw => {
      if (typeof raw === 'string') ended = JSON.parse(raw).type === 'Terminate';
      else { expect(raw.length).toBeGreaterThanOrEqual(640); frames++; }
    });
  });
  await openTranscriptions(page, 'AssemblyAI', [{ id: assemblyAIModel, type: 'transcription', tags: ['realtime'] }]);
  await chooseModel(page, assemblyAIModel);
  const tabs = page.getByRole('tablist', { name: 'Transcription results', exact: true });
  const streaming = tabs.getByRole('tab', { name: 'Streaming', exact: true });
  await expect(tabs).toHaveCount(0);
  await start(page).click();
  await expect(streaming).toBeEnabled();
  await expect(streaming).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Streaming', exact: true })).toBeEmpty();
  await expect.poll(() => !!socket).toBe(true);
  await expect(page.getByText('Connecting microphone…', { exact: true })).toBeVisible();
  expect(frames).toBe(0);
  socket!.send(JSON.stringify({ type: 'Begin', id: 'fixture-session' }));
  await expect.poll(() => frames).toBeGreaterThan(0);
  socket!.send(turn('AssemblyAI draft'));
  await expect(preview(page)).toContainText('AssemblyAI draft');
  socket!.send(turn('assemblyai final', { end_of_turn: true }));
  await stop(page).click();
  await expect.poll(() => ended).toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  socket!.send(turn('AssemblyAI final.', { end_of_turn: true, turn_is_formatted: true, words: [{ start: 100, end: 800 }] }));
  socket!.send(JSON.stringify({ type: 'Termination', audio_duration_seconds: 1 }));
  await expect(start(page)).toBeEnabled();
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: 'AssemblyAI final.' })).toHaveCount(1);
  await expect(page.getByRole('article').filter({ hasText: 'assemblyai final AssemblyAI final.' })).toHaveCount(0);

  const previous = socket;
  await start(page).click();
  await expect.poll(() => socket !== previous).toBe(true);
  await expect(page.getByText('Connecting microphone…', { exact: true })).toBeVisible();
  await cancelLive(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect.poll(() => closed).toBe(true);
  await expect(start(page)).toBeEnabled();
  await expect(streaming).toBeDisabled();
  await expect(tabs.getByRole('tab', { name: 'Finished', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('all file routes, drag and drop, interrupted SSE, and scoped finished cards', async ({ page }) => {
  const paths: string[] = [];
  const finalText = 'Final stream transcript\nSecond line\nThird line\nFourth line\nFifth line';
  let streamingAttempt = 0;
  const releaseStream = Promise.withResolvers<void>();
  await page.route(openAiFavicon, route => route.fulfill(iconResponse));
  await page.route(/\/gateway\/(api\/transcriptions(?:\/stream)?|v1\/audio\/transcriptions)$/, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split('/gateway')[1];
    paths.push(path);
    expect(await request.headerValue('X-OpenAI-Key')).toBe('fixture-provider-key');
    if (path.startsWith('/v1')) {
      expect(await request.headerValue('content-type')).toContain('multipart/form-data; boundary=');
      expect(request.postData()).toContain('filename="interview.wav"');
      expect(request.postData()).toContain(batchModel);
      return route.fulfill({ json: { text: 'Multipart transcript' } });
    }
    expect(request.postDataJSON()).toMatchObject({ model: batchModel, audio: file.buffer.toString('base64') });
    if (path === '/api/transcriptions') {
      expect(request.postDataJSON().mediaType).toBe('audio/wav');
      return route.fulfill({ json: { text: 'JSON transcript', language: 'en', segments: [{ text: 'JSON transcript', startSecond: 0, endSecond: 1 }],
        providerMetadata: { gateway: { cost: 0 }, openai: { segments: [{ text: 'JSON transcript', start: 0, end: 1, speaker: 'A' }] } },
        request: { body: '{"input":"original-request"}' }, response: { modelId: batchModel, timestamp: '2026-01-02T03:04:00Z',
          headers: { 'x-request-id': 'fixture-id' }, body: 'original response text' } } });
    }
    expect(request.postDataJSON().inputAudioFormat).toEqual({ type: 'audio/wav' });
    await releaseStream.promise;
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"transcript-delta","delta":"Incoming transcript"}\r\n\r\n' +
      (++streamingAttempt > 1 ? [
        { type: 'response-metadata', modelId: batchModel, headers: { 'x-request-id': 'stream-fixture-id', 'set-cookie': 'not-for-details' } },
        { type: 'finish', text: finalText, words: [{ text: 'fixture-word', startSecond: 0, endSecond: 1 }],
          usage: { type: 'duration', counters: { original_provider_key: 91, billable: false } },
          providerMetadata: { openai: { future: 'native-terminal-metadata' }, gateway: { cost: 0.0001875 } } },
      ].map(part => `data: ${JSON.stringify(part)}\n\n`).join('') : '') });
  });
  await openTranscriptions(page);
  await page.clock.setFixedTime(new Date('2026-01-02T03:04:00Z'));
  const composer = page.getByRole('form', { name: 'Transcription composer' });
  const streaming = page.getByRole('tab', { name: 'Streaming', exact: true });
  await expect(streaming).toBeVisible();
  await expect(streaming).toBeDisabled();
  await expect(streaming).toHaveCSS('opacity', '0.6');
  await expectIconOnly(composer.getByRole('button', { name: 'Dictate', exact: true }));
  await expectIconOnly(start(page));
  const send = composer.getByRole('button', { name: 'Send' });
  const upload = async () => { await composer.locator('input[type=file]').setInputFiles(file); await send.click(); };
  await upload();
  await expect(page.getByText('JSON transcript', { exact: true }).first()).toBeVisible();
  const metadata = page.getByRole('tabpanel', { name: 'Finished' }).locator('.audio-card-badges');
  await expect(metadata.getByText('en', { exact: true })).toBeVisible();
  await expect(metadata.locator('time')).toBeVisible();
  await expect(metadata.getByRole('img', { name: 'Estimated cost: 0.00' })).toBeVisible();
  await page.getByRole('button', { name: `Details: ${file.name}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Transcriptions', exact: true });
  await expect(dialog.getByRole('tab', { name: 'Words', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('tab', { name: 'Usage', exact: true })).toHaveCount(0);
  await dialog.getByRole('tab', { name: 'Segments', exact: true }).click();
  await expect(dialog.getByText('0.0–1.0 s · Speaker A')).toBeVisible();
  await dialog.getByRole('tab', { name: 'Request', exact: true }).click();
  await expect(dialog.getByRole('tabpanel', { name: 'Request' })).toContainText('original-request');
  await dialog.getByRole('tab', { name: 'Response', exact: true }).click();
  await expect(dialog.getByRole('tabpanel', { name: 'Response' })).toContainText('original response text');
  await expect(dialog.getByRole('tab', { name: 'OpenAI', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await chooseRoute(page, '/v1/audio/transcriptions');
  const dropped = await page.evaluateHandle(({ name, bytes, type }) => {
    const data = new DataTransfer(); data.items.add(new File([new Uint8Array(bytes)], name, { type })); return data;
  }, { name: file.name, bytes: [...file.buffer], type: file.mimeType });
  await composer.dispatchEvent('drop', { dataTransfer: dropped });
  await send.click();
  await expect(page.getByText('Multipart transcript', { exact: true })).toBeVisible();

  await chooseRoute(page, '/api/transcriptions/stream');
  try {
    await upload();
    await expect(page.getByRole('tab', { name: 'Streaming', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Streaming', exact: true })).toBeEmpty();
  } finally { releaseStream.resolve(); }
  await expect(preview(page)).toContainText('Incoming transcript');
  await expect(composer.getByRole('alert')).toContainText('ended before a final transcript');
  await send.click(); // Failed item remains queued and can be retried.
  await expect(preview(page).getByRole('heading', { name: 'gpt-4o-transcribe', exact: true })).toBeVisible();
  await expect(preview(page).locator('.transcription-copy')).toHaveCSS('-webkit-line-clamp', 'none');
  await expect(preview(page)).toContainText(finalText);
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Finished' }).getByRole('article')).toHaveCount(3);
  expect(paths).toEqual(['/api/transcriptions', '/v1/audio/transcriptions', '/api/transcriptions/stream', '/api/transcriptions/stream']);
  await page.clock.setFixedTime(new Date('2026-01-02T03:09:00Z'));
  await page.reload();
  await page.getByRole('button', { name: 'Transcriptions', exact: true }).click();
  const cards = page.getByRole('tabpanel', { name: 'Finished' }).getByRole('article');
  await expect(cards).toHaveCount(3);
  const card = cards.filter({ hasText: 'Final stream transcript' });
  const estimatedCost = 'Estimated cost: 0.0001875';
  await expect(card.getByRole('img', { name: estimatedCost })).toBeVisible();
  await expect(cards.filter({ hasText: 'Multipart transcript' }).getByRole('img', { name: /^Estimated cost:/ })).toHaveCount(0);
  const heading = card.getByRole('heading', { name: 'gpt-4o-transcribe', exact: true });
  await expect(heading).toBeVisible();
  await expect(card.locator('header .catalog-mark img')).toBeVisible();
  const badge = card.locator('header time.chat-badge');
  await expect(badge).toHaveText('5 minutes ago');
  await expect(badge).toHaveAttribute('datetime', '2026-01-02T03:04:00.000Z');
  await expect(card.locator('.audio-card-preview')).toHaveCSS('-webkit-line-clamp', '3');
  await expect(card.locator('audio')).toHaveCount(0);
  await card.getByRole('button', { name: `Details: ${file.name}` }).click();
  const textPanel = dialog.getByRole('tabpanel', { name: 'Text', exact: true });
  await expect(textPanel.getByRole('img', { name: estimatedCost })).toBeVisible();
  await expect(textPanel.locator('time')).toHaveText('5 minutes ago');
  await expect(textPanel.locator('.chat-speaker')).toHaveText('gpt-4o-transcribe');
  await expect(textPanel.locator('.chat-speaker img')).toBeVisible();
  await expect(dialog.getByRole('tab', { name: 'Gateway', exact: true })).toHaveCount(0);
  await dialog.getByRole('tab', { name: 'Words', exact: true }).click();
  const wordsPanel = dialog.getByRole('tabpanel', { name: 'Words', exact: true });
  await wordsPanel.getByRole('button', { name: 'Expand all' }).click();
  await expect(wordsPanel).toContainText('fixture-word');
  await dialog.getByRole('tab', { name: 'Usage', exact: true }).click();
  const usagePanel = dialog.getByRole('tabpanel', { name: 'Usage', exact: true });
  await usagePanel.getByRole('button', { name: 'Expand all' }).click();
  await expect(usagePanel).toContainText('original_provider_key');
  await dialog.getByRole('tab', { name: 'Headers', exact: true }).click();
  await expect(dialog.getByRole('tabpanel', { name: 'Headers' })).toContainText('stream-fixture-id');
  await expect(dialog.getByRole('tabpanel', { name: 'Headers' })).not.toContainText('not-for-details');
  await dialog.getByRole('tab', { name: 'OpenAI', exact: true }).click();
  await expect(dialog.getByRole('tabpanel', { name: 'OpenAI' })).toContainText('native-terminal-metadata');
  await page.keyboard.press('Escape');
  const copy = card.getByRole('button', { name: 'Copy', exact: true });
  const download = card.getByRole('button', { name: 'Download', exact: true });
  const more = card.locator('header').getByRole('button', { name: 'More actions for interview.wav', exact: true });
  const deleteAction = page.getByRole('menuitem', { name: 'Delete', exact: true });
  for (const control of [copy, download, more]) await expectIconOnly(control);
  await expect(more.locator('svg.lucide-ellipsis-vertical')).toBeVisible();

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await copy.click();
  await expect.poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n')).toBe(finalText);
  const downloaded = page.waitForEvent('download');
  await download.click();
  const output = await downloaded;
  expect(output.suggestedFilename()).toBe('interview.txt');
  expect(await readFile(await output.path(), 'utf8')).toBe(finalText);

  await expect(card.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  await expect(deleteAction).toBeHidden();
  await more.press('Enter');
  await expect(deleteAction).toHaveText('Delete');
  await expect(deleteAction.locator('svg')).toBeVisible();
  await expect(deleteAction).toBeFocused();
  await deleteAction.press('Enter');
  await expect(card).toHaveCount(0);
  await expect(cards).toHaveCount(2);
});

test('AirCaps billing and upstream deletion diagnostics are only in Details after reload', async ({ page }) => {
  const batch = 'aircapsai/a5s-async-v1', live = 'aircapsai/aircaps-live-1';
  const url = 'wss://api.aircaps.com/v1/realtime', token = 'aircaps_rt_fixture';
  const warning = 'AirCaps transcript deletion could not be confirmed.';
  await mockAudio(page);
  await page.route('**/gateway/api/transcriptions', route => route.fulfill({ json: {
    text: 'Uploaded transcript', segments: [], language: 'en', durationInSeconds: 2,
    warnings: [{ type: 'other', message: warning }], providerMetadata: { aircapsai: { cleanup: { deleted: false } } },
  } }));
  await page.route(`**/gateway/api/realtime/token/${live}`, route => route.fulfill({ json: { url, token, expiresAt: Math.floor(Date.now() / 1000) + 60 } }));
  await page.routeWebSocket(`${url}?token=${token}`, socket => {
    const send = (packet: object) => socket.send(JSON.stringify(packet));
    socket.onMessage(raw => {
      if (typeof raw !== 'string') return;
      const { type } = JSON.parse(raw);
      if (type === 'start') send({ type: 'ready', model: 'aircaps-live-1', encoding: 'pcm_s16le', sample_rate: 16000, language: 'en' });
      if (type === 'finish') {
        send({ type: 'transcript', text: 'Realtime transcript', is_final: true });
        send({ type: 'finished', audio_ms: 3000, billed_ms: 4200 });
      }
    });
  });
  await openTranscriptions(page, 'AirCapsAI', [{ id: batch, type: 'transcription' }, { id: live, type: 'transcription', tags: ['realtime'] }]);
  await chooseModel(page, batch);
  const composer = transcriptionComposer(page);
  await composer.locator('input[type=file]').setInputFiles(file);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  const cards = page.getByRole('tabpanel', { name: 'Finished', exact: true }).getByRole('article');
  await expect(cards.filter({ hasText: 'Uploaded transcript' })).toBeVisible();
  await chooseModel(page, live);
  await start(page).click();
  await expect(mute(page)).toBeVisible();
  await stop(page).click();
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  await expect(cards).toHaveCount(2);

  await page.reload();
  await page.getByRole('button', { name: 'Transcriptions', exact: true }).click();
  await expect(cards).toHaveCount(2);
  const uploaded = cards.filter({ hasText: 'Uploaded transcript' });
  const realtime = cards.filter({ hasText: 'Realtime transcript' });
  await expect(uploaded.getByText('en', { exact: true })).toBeVisible();
  await expect(uploaded.getByText('2 s', { exact: true })).toBeVisible();
  await expect(uploaded).not.toContainText(warning);
  await expect(realtime.getByText('3 s', { exact: true })).toBeVisible();
  await expect(realtime).not.toContainText('Billed');

  async function inspect(card: Locator, tab: string, search: string) {
    await card.getByRole('button', { name: /^Details:/ }).click();
    const details = page.getByRole('dialog', { name: 'Transcriptions', exact: true });
    await details.getByRole('tab', { name: tab, exact: true }).click();
    const panel = details.getByRole('tabpanel', { name: tab, exact: true });
    await panel.getByRole('searchbox', { name: 'Search JSON' }).fill(search);
    return panel;
  }
  const warnings = await inspect(uploaded, 'Warnings', warning);
  await expect(warnings).toContainText(warning);
  await page.getByRole('dialog', { name: 'Transcriptions', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
  const provider = await inspect(realtime, 'AirCapsAI', 'billed_ms');
  await expect(provider.getByRole('treeitem', { name: /billed_ms.*4200/ })).toBeVisible();
});

test('Finished searches transcript text, models, and filenames, including when new results arrive', async ({ page }) => {
  const texts = ['The café migration plan.', 'We discussed the budget.'];
  let uploaded = 0;
  await page.route(openAiFavicon, route => route.abort());
  await page.route('**/gateway/api/transcriptions', route => route.fulfill({ json: { text: texts[uploaded++] } }));
  await openTranscriptions(page);
  const composer = page.getByRole('form', { name: 'Transcription composer' });
  const send = composer.getByRole('button', { name: 'Send', exact: true });
  const upload = async (name: string) => {
    await composer.locator('input[type=file]').setInputFiles({ ...file, name });
    await send.click();
    await expect(send).toBeVisible();
  };
  const finished = page.getByRole('tabpanel', { name: 'Finished', exact: true });
  const tabs = page.getByRole('tablist', { name: 'Transcription results', exact: true });
  const streaming = tabs.getByRole('tab', { name: 'Streaming', exact: true });
  await expect(tabs.getByRole('tab', { name: 'Finished', exact: true })).toHaveAttribute('aria-selected', 'true');
  const search = finished.getByRole('searchbox', { name: 'Search transcriptions', exact: true });
  const cards = finished.getByRole('article');
  const transcripts = cards.locator('.audio-card-preview');
  await expect(search).toHaveCount(0);
  await expect(finished.getByRole('status')).toHaveCount(0);

  await upload('interview.wav');
  await expect(tabs.getByRole('tab', { name: 'Finished', exact: true }).locator('svg[aria-hidden="true"]')).toHaveCount(1);
  await expect(streaming.locator('svg[aria-hidden="true"]')).toHaveCount(1);
  await expect(streaming).toBeDisabled();
  await expect(search).toHaveAttribute('placeholder', 'Search...');
  await expect(cards.getByRole('heading', { name: batchModel, exact: true })).toBeVisible();
  await expect(cards.locator('.catalog-mark img')).toHaveCount(0);
  await search.fill('budget');
  await expect(finished.getByRole('status')).toHaveText('No matching transcriptions.');
  await expect(cards).toHaveCount(0);
  await upload('roadmap.wav');
  await expect(transcripts).toHaveText([texts[1]]);
  await search.clear();
  await expect(transcripts).toHaveText([texts[1], texts[0]]);

  await page.reload();
  await page.getByRole('button', { name: 'Transcriptions', exact: true }).click();
  await expect(cards).toHaveCount(2);
  await search.fill('gpt-4o-transcribe');
  await expect(transcripts).toHaveText([texts[1], texts[0]]);
  await search.fill('CAFÉ migr');
  await expect(transcripts).toHaveText([texts[0]]);
  await search.fill('roadmap');
  await expect(transcripts).toHaveText([texts[1]]);
  await expect(streaming).toBeDisabled();
  await expect(page.getByRole('tabpanel', { name: 'Streaming', exact: true })).toBeHidden();

  await page.evaluate(() => localStorage.setItem('streaik.language', 'nl'));
  await page.goto('/transcriptions');
  await expect(page.getByRole('searchbox', { name: 'Transcripties zoeken', exact: true })).toHaveAttribute('placeholder', 'Zoeken...');
});

test.describe('Dutch regional settings with English interface', () => {
  test.use({ locale: 'nl-NL' });

  test('transcription durations and segment timestamps use regional formatting', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('streaik.language', 'en'));
    await page.route('**/gateway/api/transcriptions', route => route.fulfill({ json: {
      text: 'Timed transcript', durationInSeconds: 1234.2,
      segments: [{ text: 'Timed transcript', startSecond: 1233.5, endSecond: 1234 }],
    } }));
    await openTranscriptions(page);
    const composer = page.getByRole('form', { name: 'Transcription composer' });
    await composer.locator('input[type=file]').setInputFiles(file);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    const card = page.getByRole('tabpanel', { name: 'Finished' }).getByRole('article');
    await expect(card).toContainText('1.234 s');
    await card.getByRole('button', { name: /^Details:/ }).click();
    await page.getByRole('dialog', { name: 'Transcriptions', exact: true }).getByRole('tab', { name: 'Segments', exact: true }).click();
    await expect(card.getByText('1.233,5–1.234,0 s', { exact: true })).toBeVisible();
  });
});

test('the icon-only Stop button cancels a file transcription and keeps the audio queued', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!String(input).endsWith('/gateway/api/transcriptions')) return original(input, init);
      const { dataset } = document.documentElement;
      const signal = init?.signal;
      dataset.transcriptionUpload = 'pending';
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => {
          dataset.transcriptionUpload = 'aborted';
          reject(signal.reason);
        }, { once: true });
      });
    };
  });
  await openTranscriptions(page);
  const composer = page.getByRole('form', { name: 'Transcription composer' });
  const send = composer.getByRole('button', { name: 'Send', exact: true });
  const stopUpload = composer.getByRole('button', { name: 'Stop', exact: true });
  await composer.locator('input[type=file]').setInputFiles(file);
  await send.click();
  await expect(page.locator('html')).toHaveAttribute('data-transcription-upload', 'pending');
  await expect(stopUpload).toHaveText('');
  await expect(stopUpload.locator('svg.lucide-square')).toBeVisible();
  await page.mouse.move(0, 0); // Leave the Send/Stop slot before hovering the new control.
  await stopUpload.hover();
  await expect(page.getByRole('tooltip', { name: 'Stop', exact: true })).toBeVisible();
  await stopUpload.click();
  await expect(page.locator('html')).toHaveAttribute('data-transcription-upload', 'aborted');
  await expect(send).toBeEnabled();
  await expect(composer.getByRole('list', { name: 'Audio attachments' })).toContainText(file.name);
  await expect(composer.getByRole('alert')).toHaveCount(0);
});

async function mockAudio(page: Page) {
  await page.addInitScript(() => {
    const active = new AudioContext();
    const output = active.createMediaStreamDestination();
    const oscillator = active.createOscillator(); oscillator.connect(output); oscillator.start();
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      if (document.documentElement.dataset.denyMic) throw new DOMException('Denied', 'NotAllowedError');
      await active.resume();
      const stream = output.stream.clone();
      Object.assign(window, { fixtureMicTracks: stream.getAudioTracks() });
      document.documentElement.dataset.track = 'active';
      for (const track of stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => { stop(); document.documentElement.dataset.track = 'stopped'; };
      }
      return stream;
    } });
  });
}

function microphoneTracks(page: Page) {
  return page.evaluate(() => (window as Window & { fixtureMicTracks?: MediaStreamTrack[] }).fixtureMicTracks?.map(track => track.enabled));
}

test('Chat voice sends only completed turns through ordinary chat and falls back to gateway speech', async ({ page }) => {
  const chat = 'openai/gpt-6-luna', speech = 'deepgram/aura-2-asteria-en';
  await mockAudio(page);
  await page.addInitScript(({ chat, speech, transcriber }) => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, local: [],
      assignments: { 'welcome-message': null, 'conversation-name': null }, overrides: [
      { id: 'chat', definition: { name: 'ChatAgent', description: 'Chat.', instructions: 'Chat', model: { id: chat },
        transcription: { id: transcriber }, speech: { model: { id: speech }, outputFormat: { type: 'audio/wav', rate: 24000 } } } },
      { id: 'transcription', definition: { name: 'TranscriptionAgent', description: 'Transcribe.', instructions: 'Transcribe', model: { id: 'deepgram/nova-2' } } },
    ] }));
    const startAudio = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof startAudio>) {
      document.documentElement.dataset.spoke = 'yes';
      return startAudio.apply(this, args);
    };
  }, { chat, speech, transcriber: deepgramModel });

  let socket: WebSocketRoute | undefined, directSpeech = 0, fallbackSpeech = 0;
  let releaseSecond!: () => void;
  const secondReply = new Promise<void>(resolve => { releaseSecond = resolve; });
  const requests: { model: string; messages: { role: string; parts: { text?: string }[] }[] }[] = [];
  await page.routeWebSocket('wss://api.deepgram.com/v1/listen?*', ws => { socket = ws; });
  await page.route(`**/gateway/api/realtime/token/${deepgramModel}`, route => route.fulfill({ json: {
    url: deepgramSocket, token: 'fixture-ephemeral', expiresAt: Math.floor(Date.now() / 1000) + 60,
  } }));
  await page.route(`**/gateway/api/realtime/token/${speech}`, route => {
    directSpeech++;
    return route.fulfill({ status: 502, body: 'Direct speech is temporarily unavailable.' });
  });
  await page.route('**/gateway/api/speech/stream', route => {
    fallbackSpeech++;
    expect(route.request().postDataJSON()).toMatchObject({ model: speech, text: [{ type: 'text', text: fallbackSpeech === 1 ? 'Voice reply 1' : 'Voice reply 3' }],
      outputFormat: { type: 'audio/wav', rate: 24000 } });
    return route.fulfill({ contentType: 'text/event-stream', body: [
      { type: 'audio', audio: Buffer.alloc(2400).toString('base64'), audioFormat: { type: 'audio/pcm', rate: 24000 } }, { type: 'finish' },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') });
  });
  await page.route('**/gateway/api/chat', async route => {
    requests.push(route.request().postDataJSON());
    const number = requests.length;
    if (number === 2) await secondReply;
    const frames = [{ type: 'start', messageId: 'reused-provider-id' }, { type: 'text-start', id: 'text' },
      { type: 'text-delta', id: 'text', delta: `Voice reply ${number}` }, { type: 'text-end', id: 'text' }, { type: 'finish', finishReason: 'stop' }];
    return route.fulfill({ contentType: 'text/event-stream', headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
      body: frames.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n' });
  });
  await connectFixture(page, 'Deepgram', [{ id: chat, type: 'language' }, { id: speech, type: 'speech', tags: ['realtime'] },
    { id: deepgramModel, type: 'transcription', tags: ['realtime'] }, { id: 'deepgram/nova-2', type: 'transcription', tags: ['realtime'] }]);
  await saveFixtureKey(page, 'OpenAI');
  const composer = page.getByRole('form', { name: 'Message composer' });
  const draft = composer.getByRole('textbox', { name: 'Message' });
  const startVoice = composer.getByRole('button', { name: 'Start voice session', exact: true });
  const stopVoice = composer.getByRole('button', { name: 'Stop voice session', exact: true });
  await expect(startVoice).toBeEnabled();
  await draft.fill('A typed draft');
  await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await draft.clear();
  await composer.locator('input[type=file]').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') });
  await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await composer.getByRole('button', { name: 'Remove note.txt' }).click();
  await startVoice.click();
  await expect(stopVoice).toBeEnabled();
  await expect(composer.getByRole('button', { name: 'Dictate', exact: true })).toHaveCount(0);
  const result = (transcript: string, start: number, is_final: boolean, speech_final: boolean) => socket!.send(JSON.stringify({
    type: 'Results', start, duration: 1, is_final, speech_final, channel: { alternatives: [{ transcript }] },
  }));
  result('Preview does not send', 0, false, false);
  await expect(draft).toHaveValue('Preview does not send');
  expect(requests).toHaveLength(0);
  result('First fragment', 0, true, false);
  await expect(draft).toHaveValue('First fragment');
  expect(requests).toHaveLength(0);
  result('completes the turn', 1, true, true);
  result('completes the turn', 1, true, true);
  await expect(page.getByText('Voice reply 1', { exact: true })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].model).toBe(chat);
  expect(requests[0].messages.filter(({ role }) => role === 'user').flatMap(({ parts }) => parts.map(part => part.text))).toEqual(['First fragment completes the turn']);
  await expect(page.locator('html')).toHaveAttribute('data-spoke', 'yes');
  expect([directSpeech, fallbackSpeech]).toEqual([1, 1]);
  result('A second question', 2, true, true);
  try {
    await expect.poll(() => requests.length).toBe(2);
    result('Queuing a third', 3, false, false);
    await expect(draft).toHaveValue('Queuing a third');
    result('A queued question', 3, true, true);
    await expect(draft).toHaveValue('');
    expect(requests).toHaveLength(2);
  } finally { releaseSecond(); }
  await expect(page.getByText('Voice reply 2', { exact: true })).toBeVisible();
  await expect(page.getByText('Voice reply 3', { exact: true })).toBeVisible();
  await expect.poll(() => [directSpeech, fallbackSpeech]).toEqual([2, 2]);
  result('Unfinished draft', 4, false, false);
  await expect(draft).toHaveValue('Unfinished draft');
  await stopVoice.click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect(draft).toHaveValue('');
  await page.reload();
  await expect(page.getByText('First fragment completes the turn', { exact: true })).toBeVisible();
  await expect(page.getByText('Voice reply 3', { exact: true })).toBeVisible();
  await expect(page.getByText('Unfinished draft', { exact: true })).toHaveCount(0);
  expect(requests).toHaveLength(3);
});

test('Agent chat gates voice on the selected agent’s own transcription setting', async ({ page }) => {
  const model = 'openai/gpt-6-luna';
  await page.addInitScript(({ model, transcriber }) => {
    const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
    localStorage.setItem(`streaik.agents.v1:${scope}`, JSON.stringify({ version: 1, assignments: {}, overrides: [
      { id: 'transcription', definition: { name: 'TranscriptionAgent', description: 'Transcribe.', instructions: 'Transcribe', model: { id: transcriber } } },
    ], local: [{ id: 'voice', definition: { name: 'Voice helper', description: 'Voice.', instructions: 'Chat', model: { id: model }, transcription: { id: transcriber } } },
      { id: 'text', definition: { name: 'Text helper', description: 'Text.', instructions: 'Chat', model: { id: model } } }] }));
  }, { model, transcriber: deepgramModel });
  await connectFixture(page, 'OpenAI', [{ id: model, type: 'language' }, { id: deepgramModel, type: 'transcription', tags: ['realtime'] }]);
  const voice = page.getByRole('button', { name: 'Start voice session', exact: true });
  await expect(voice).toBeEnabled(); // Model chat inherits the fallback.
  await page.getByRole('button', { name: 'Agent chat', exact: true }).click();
  const picker = page.getByRole('button', { name: 'Agent', exact: true });
  await picker.click();
  await page.getByRole('option', { name: 'Text helper', exact: true }).click();
  await expect(voice).toHaveCount(0);
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Still chat normally');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await draft.clear();
  await picker.click();
  await page.getByRole('option', { name: 'Voice helper', exact: true }).click();
  await expect(voice).toBeEnabled();
});

for (const model of [liveModel, composerModel]) test(`${model} microphone uses only the ephemeral secret, saves confirmed turns and releases capture`, async ({ page }) => {
  await mockAudio(page);
  await page.addInitScript(() => {
    class Events extends EventTarget {
      readyState = 'connecting';
      close() { this.readyState = 'closed'; }
      send() {}
    }
    class Peer extends EventTarget {
      channel = new Events();
      createDataChannel() { return this.channel; }
      addTrack(track: MediaStreamTrack) {
        const fixture = window as Window & { fixturePeerTracks?: MediaStreamTrack[] };
        (fixture.fixturePeerTracks ??= []).push(track);
      }
      async createOffer() { return { sdp: 'fixture-offer' }; }
      async setLocalDescription() {}
      async setRemoteDescription() {
        this.channel.readyState = 'open';
        window.addEventListener('fixture-openai', event => this.channel.dispatchEvent(new MessageEvent('message', {
          data: JSON.stringify((event as CustomEvent).detail),
        })));
      }
      close() { document.documentElement.dataset.peer = 'closed'; }
    }
    Object.defineProperty(window, 'RTCPeerConnection', { value: Peer });
  });
  let expired = false;
  let secretRequests = 0;
  await page.route('**/gateway/v1/realtime/client_secrets', async route => {
    secretRequests++;
    expect(await route.request().headerValue('x-openai-key')).toBe('fixture-provider-key');
    expect(route.request().postDataJSON()).toEqual({ session: { type: 'transcription', audio: { input: {
      transcription: { model }, turn_detection: { type: 'server_vad' },
    } } } });
    await route.fulfill({ json: { value: `test-ephemeral-secret-${secretRequests}`,
      expires_at: expired ? 1 : await page.evaluate(() => Math.floor(Date.now() / 1000) + 60) } });
  });
  await page.route('https://api.openai.com/v1/realtime/calls', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    expect(await route.request().headerValue('authorization')).toBe(`Bearer test-ephemeral-secret-${secretRequests}`);
    expect(await route.request().headerValue('x-openai-key')).toBeNull();
    expect(route.request().postData()).toBe('fixture-offer');
    return route.fulfill({ contentType: 'application/sdp', headers, body: 'fixture-answer' });
  });
  await openTranscriptions(page, 'OpenAI', [
    { id: batchModel, type: 'transcription', tags: [] }, { id: model, type: 'transcription', tags: ['realtime'] },
  ]);
  await expect(start(page)).toBeDisabled();
  await chooseModel(page, model);
  if (model === liveModel) await page.clock.install();
  await start(page).click();
  await expect(mute(page)).toBeEnabled();
  await expect(page.getByText('Listening…', { exact: true })).toHaveCount(0);
  await expect(dictateButton(transcriptionComposer(page))).toHaveCount(0);
  await expectIconOnly(mute(page));
  await mute(page).click();
  await expect(unmute(page).locator('svg.lucide-mic-off')).toBeVisible();
  await expect.poll(() => microphoneTracks(page)).toEqual([false]);
  await unmute(page).click();
  await expect.poll(() => microphoneTracks(page)).toEqual([true]);
  async function event(type: string, fields: Record<string, string>) {
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent('fixture-openai', { detail })), { type, ...fields });
  }
  await event('conversation.item.input_audio_transcription.delta', { item_id: 'one', delta: 'Draft words' });
  await expect(preview(page)).toContainText('Draft words');
  await event('conversation.item.input_audio_transcription.completed', { item_id: 'one', transcript: 'Confirmed words' });
  await mute(page).click();
  await expect(unmute(page)).toBeEnabled();
  let confirmed = 'Confirmed words';
  if (model === liveModel) {
    await page.clock.fastForward(55 * 60_000);
    const senders = () => page.evaluate(() => (window as Window & { fixturePeerTracks?: MediaStreamTrack[] })
      .fixturePeerTracks?.map(track => [track.readyState, track.enabled]));
    await expect.poll(senders).toEqual([['ended', false], ['live', false]]);
    await expect(unmute(page)).toBeEnabled();
    await unmute(page).click();
    await expect.poll(senders).toEqual([['ended', false], ['live', true]]);
    await event('conversation.item.input_audio_transcription.completed', { item_id: 'one', transcript: 'After renewal' });
    confirmed += ' After renewal';
    await expect(preview(page)).toContainText(confirmed);
  }
  await expectIconOnly(stop(page));
  await stop(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect(page.locator('html')).toHaveAttribute('data-peer', 'closed');
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: confirmed })).toHaveCount(1);

  expired = true;
  await start(page).click();
  await expect(page.getByRole('alert')).toContainText('credential expired');
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await page.evaluate(() => { document.documentElement.dataset.denyMic = 'true'; });
  await start(page).click();
  await expect(page.getByRole('alert')).toContainText('Allow microphone access');
  expect(secretRequests).toBe(model === liveModel ? 3 : 2);
});

test('Gladia Connect keeps file and realtime settings separate and drains Solaria 3 on stop', { tag: '@provider-forms' }, async ({ page }) => {
  await mockAudio(page);
  const model = 'gladia/solaria-3';
  const batch = 'gladia/solaria-1';
  const url = 'wss://eu.api.gladia.io/v2/live?token=fixture-ephemeral&hint=kept';
  await page.route('**/gateway/api/transcriptions', async route => {
    expect(await route.request().headerValue('x-gladia-key')).toBe('fixture-provider-key');
    expect(route.request().postDataJSON()).toMatchObject({ model, providerOptions: { gladia: {
      language_config: { languages: ['fr'], code_switching: true }, diarization: true, custom_vocabulary: true,
      custom_vocabulary_config: { vocabulary: ['Streaik'] },
    } } });
    expect(route.request().postDataJSON().providerOptions.gladia.profile).toBeUndefined();
    await route.fulfill({ json: { text: 'Gladia file result', segments: [] } });
  });
  await page.route(`**/gateway/api/realtime/token/${model}`, async route => {
    expect(await route.request().headerValue('x-gladia-key')).toBe('fixture-provider-key');
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ sessionConfig: { providerOptions: { gladia: { encoding: 'wav/pcm', sample_rate: 16000, channels: 1, bit_depth: 16,
      profile: 'precise', language_config: { languages: ['en', 'nl'], code_switching: true },
      messages_config: { receive_partial_transcripts: true, receive_lifecycle_events: true } } } } });
    expect(body.sessionConfig.providerOptions.gladia.custom_vocabulary).toBeUndefined();
    await route.fulfill({ json: { url, token: 'fixture-session', expiresAt: Math.floor(Date.now() / 1000) + 60 } });
  });
  let voicedFrames = 0, silentFrames = 0, closeSocket: (() => void) | undefined;
  let releaseReady: (() => void) | undefined, releaseEnd: (() => void) | undefined;
  await page.routeWebSocket(url, socket => {
    closeSocket = () => socket.close({ code: 1011 });
    const ready = () => socket.send(JSON.stringify({ type: 'start_recording' }));
    if (releaseReady) ready(); else releaseReady = ready;
    let previewSent = false;
    socket.onMessage(body => {
      if (typeof body !== 'string') {
        if (body.some(byte => byte !== 0)) voicedFrames++;
        else silentFrames++;
        if (!previewSent) for (const text of ['Gladia draft', 'Revised Gladia draft']) {
          socket.send(JSON.stringify({ type: 'transcript', data: { id: 'final-1', is_final: false, utterance: { text } } }));
        }
        previewSent = true;
      } else if (JSON.parse(body).type === 'stop_recording') {
        socket.send(JSON.stringify({ type: 'stop_recording' }));
        socket.send(JSON.stringify({ type: 'post_final_transcript' }));
        releaseEnd = () => {
          const final = JSON.stringify({ type: 'transcript', data: { id: 'final-1', is_final: true, utterance: { text: 'Gladia final', start: 0, end: 1, speaker: 0 } } });
          socket.send(final);
          socket.send(final);
          socket.send(JSON.stringify({ type: 'end_session' }));
        };
      }
    });
  });
  await openTranscriptions(page, 'Gladia', [{ id: batch, type: 'transcription' }, { id: model, type: 'transcription', tags: ['realtime'] }]);
  await chooseModel(page, batch);
  await expect(start(page)).toBeDisabled();
  await chooseModel(page, model);
  const dialog = await transcriptionSettings(page);
  const fileForm = dialog.locator('section').filter({ has: page.getByRole('heading', { name: 'File transcription', exact: true }) });
  const liveForm = dialog.locator('section').filter({ has: page.getByRole('heading', { name: 'Real-time', exact: true }) });
  const enter = async (control: Locator, text: string) => { await control.fill(text); await control.press('Enter'); };
  await enter(fileForm.getByLabel('Languages', { exact: true }), 'fr');
  await fileForm.getByRole('switch', { name: 'Code switching' }).check();
  await fileForm.getByRole('switch', { name: 'Speakers' }).check();
  await fileForm.getByRole('switch', { name: 'Custom vocabulary' }).check();
  await enter(fileForm.getByLabel('Vocabulary', { exact: true }), 'Streaik');
  await expect(fileForm.getByText('Detect entities')).toHaveCount(0);
  for (const language of ['en', 'nl']) await enter(liveForm.getByLabel('Languages', { exact: true }), language);
  await liveForm.getByRole('switch', { name: 'Code switching' }).check();
  await liveForm.getByRole('combobox', { name: 'Profile' }).click();
  await page.getByRole('option', { name: 'Precise', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  const composer = transcriptionComposer(page);
  await composer.locator('input[type=file]').setInputFiles(file);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Gladia file result', { exact: true })).toBeVisible();
  await start(page).click();
  await expect.poll(() => !!releaseReady).toBe(true);
  await expect(cancelLive(page)).toBeVisible();
  expect(voicedFrames + silentFrames).toBe(0);
  releaseReady?.();
  await expect(preview(page)).toHaveText(/Revised Gladia draft/);
  await expect.poll(() => voicedFrames).toBeGreaterThan(0);
  const silenceBeforeMute = silentFrames;
  await mute(page).click();
  await expect.poll(() => silentFrames).toBeGreaterThan(silenceBeforeMute);
  const voiceBeforeUnmute = voicedFrames;
  await unmute(page).click();
  await expect.poll(() => voicedFrames).toBeGreaterThan(voiceBeforeUnmute);
  await mute(page).click();
  await stop(page).click();
  await expect.poll(() => !!releaseEnd).toBe(true);
  await expect(preview(page)).toContainText('Revised Gladia draft');
  releaseEnd?.();
  await expect(preview(page)).toContainText('Gladia final');
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  const saved = page.getByRole('tabpanel', { name: 'Finished' }).getByRole('article').filter({ hasText: 'Gladia final' });
  await expect(saved).toHaveCount(1);
  await expect(saved.getByText('Gladia final', { exact: true })).toBeVisible();
  await start(page).click();
  await expect(mute(page)).toBeEnabled();
  await expect.poll(() => microphoneTracks(page)).toEqual([true]);
  closeSocket?.();
  await expect(page.getByRole('alert')).toContainText('Gladia microphone transcription disconnected');
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await start(page).click();
  await expect(mute(page)).toBeEnabled();
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
});

for (const [model, label, element, edit, languageOptions] of [
  ['openai/gpt-live-transcribe', 'Languages', 'textarea', '["nl"]', { languages: ['nl'] }],
  ['openai/gpt-realtime-whisper', 'Language', 'input', 'nl', { language: 'nl' }],
] as const) test(`${model} saves native language settings and uses ephemeral WebSocket transcription`, { tag: '@provider-forms' }, async ({ page }, testInfo) => {
  await mockAudio(page);
  await page.route('**/gateway/v1/realtime/client_secrets', async route => {
    expect(route.request().postDataJSON()).toEqual({ session: { type: 'transcription', audio: { input: {
      format: { type: 'audio/pcm', rate: 24000 }, transcription: { model, ...languageOptions }, turn_detection: null,
    } } } });
    await route.fulfill({ json: { value: 'test-ephemeral-secret', expires_at: Math.floor(Date.now() / 1000) + 60 } });
  });
  let frames = 0;
  await page.routeWebSocket('wss://api.openai.com/v1/realtime?intent=transcription', socket => {
    socket.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'input_audio_buffer.append') {
        expect(Buffer.from(message.audio, 'base64').length).toBeGreaterThan(0);
        if (++frames === 1) socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'live1', delta: 'Preview before stop' }));
      } else if (message.type === 'input_audio_buffer.commit') {
        socket.send(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'live1' }));
        socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'live1', transcript: 'Final live transcript' }));
      }
    });
  });
  await openTranscriptions(page, 'OpenAI', [{ id: model, type: 'transcription', tags: ['realtime'] }]);
  await chooseModel(page, model);
  await expect(start(page)).toBeEnabled();
  const dialog = await transcriptionSettings(page);
  await expect(dialog.getByLabel('Real-time model')).toHaveCount(0);
  await expect(dialog.getByText('Native options', { exact: true })).toHaveCount(0);
  const groups = dialog.locator('.chat-provider-schema-group');
  await expect(groups).toHaveCount(3);
  for (const group of await groups.all()) await expect(group).toHaveCSS('border-top-width', '0px');
  const realtime = dialog.locator('section').filter({ has: page.getByRole('heading', { name: 'Real-time', exact: true }) });
  const language = realtime.getByRole('textbox', { name: label, exact: true }).and(realtime.locator(element));
  await expect(language).toHaveClass(element === 'input' ? /\bui-input\b/ : /\bui-textarea\b/);
  await language.fill(edit);
  await dialog.screenshot({ path: testInfo.outputPath('realtime-settings.png') });
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await transcriptionSettings(page);
  await expect(language).toHaveValue(element === 'input' ? edit : JSON.stringify(['nl'], null, 2));
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  // Wrap Playwright's routed WebSocket after its init script has installed it.
  await page.evaluate(() => {
    const RoutedWebSocket = window.WebSocket;
    window.WebSocket = class extends RoutedWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (String(url).startsWith('wss://api.openai.com')) {
          document.documentElement.dataset.micAuth = JSON.stringify(protocols) === JSON.stringify(['realtime', 'openai-insecure-api-key.test-ephemeral-secret']) ? 'ephemeral' : 'invalid';
        }
      }
    };
  });
  await start(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-mic-auth', 'ephemeral');
  await expect(preview(page)).toContainText('Preview before stop');
  await stop(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect(preview(page)).toContainText('Final live transcript');
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: 'Final live transcript' })).toHaveCount(1);
});

for (const [live, vad] of [[true, false], [false, false], [true, true]]) test(`Morph ${live ? 'live' : 'dictation'} uses direct PCM with ${vad ? 'server VAD' : 'manual commit'}`, { tag: '@provider-forms' }, async ({ page }) => {
  const nativeModel = live ? 'morph-transcribe-live' : 'morph-transcribe';
  const model = `morph/${nativeModel}`;
  const secret = 'ek_0123456789abcdef0123456789abcdef';
  const turnDetection = vad ? { type: 'server_vad', threshold: 0.6 } : null;
  await mockAudio(page);
  let leases = 0, frames = 0, commits = 0;
  await page.route('**/gateway/v1/realtime/client_secrets', async route => {
    leases++;
    expect(route.request().headers()['x-morph-key']).toBeTruthy();
    expect(route.request().postDataJSON()).toEqual({ expires_after: { anchor: 'created_at', seconds: 60 },
      session: { type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: 16000 }, turn_detection: turnDetection,
        transcription: { model, language: 'nl', ...(live ? { chunk_ms: 320 } : { style: 'clean' }) } } } } });
    await route.fulfill({ json: { value: secret, expires_at: Math.floor(Date.now() / 1000) + 60, url: 'wss://untrusted.invalid/' } });
  });
  await page.routeWebSocket(`wss://api.morphllm.com/v1/realtime?intent=transcription&model=${nativeModel}`, socket => {
    function finish() {
      socket.send(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'turn' }));
      socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'turn', transcript: 'Morph final',
        usage: live ? { type: 'duration', seconds: 1 } : { type: 'tokens', input_tokens: 12 } }));
    }
    socket.onMessage(raw => {
      const event = JSON.parse(String(raw));
      if (event.type === 'input_audio_buffer.append') {
        expect(Buffer.from(event.audio, 'base64').length).toBeGreaterThan(0);
        if (++frames === 1 && vad) finish();
        else if (frames === 1 && live) socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'turn', delta: 'Morph preview' }));
      } else {
        expect(event).toEqual({ type: 'input_audio_buffer.commit' });
        commits++;
        finish();
      }
    });
  });
  await openTranscriptions(page, 'Morph', [{ id: model, type: 'transcription', tags: ['realtime'] }]);
  await chooseModel(page, model);
  const dialog = await transcriptionSettings(page);
  async function select(label: string, value: string) {
    await dialog.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: value, exact: true }).click();
  }
  await select('Sample rate (Hz)', '16000');
  await dialog.getByLabel('Language', { exact: true }).fill('nl');
  if (live) await select('Chunk size (ms)', '320');
  else await select('Style', 'clean');
  if (vad) await dialog.getByLabel('Turn detection', { exact: true }).fill(JSON.stringify(turnDetection));
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await page.evaluate(secret => {
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (String(url).startsWith('wss://api.morphllm.com/'))
          document.documentElement.dataset.morphSecret = String(Array.isArray(protocols) && protocols.length === 2
            && protocols[0] === 'realtime' && protocols[1] === `openai-insecure-api-key.${secret}`);
      }
    };
  }, secret);
  await start(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-morph-secret', 'true');
  await expect.poll(() => frames).toBeGreaterThan(0);
  if (live) await expect(preview(page)).toContainText(vad ? 'Morph final' : 'Morph preview');
  expect(commits).toBe(0);
  await stop(page).click();
  await expect(preview(page)).toContainText('Morph final');
  if (vad) {
    await page.getByRole('tab', { name: 'Finished', exact: true }).click();
    await expect(page.getByRole('article').filter({ hasText: 'Morph final' })).toHaveCount(1);
  }
  expect(commits).toBe(vad ? 0 : 1);
  expect(leases).toBe(1);
});

test('GPT Live Transcribe retries a failed renewal, switches audio once, and saves one ordered transcript', async ({ page }) => {
  const model = 'openai/gpt-live-transcribe';
  const renewal = 55 * 60_000;
  await mockAudio(page);
  let secrets = 0;
  const allowReplacement = Promise.withResolvers<void>();
  const allowNextRenewal = Promise.withResolvers<void>();
  await page.route('**/gateway/v1/realtime/client_secrets', async route => {
    const id = ++secrets;
    expect(route.request().postDataJSON().session.audio.input.transcription.model).toBe(model);
    if (id === 2) return route.fulfill({ status: 503 });
    if (id === 3) await allowReplacement.promise;
    if (id === 4) await allowNextRenewal.promise;
    return route.fulfill({ json: { value: `fixture-ephemeral-${id}` } });
  });
  const connections: { socket: WebSocketRoute; voice: number; silence: number; commits: number; closed: boolean }[] = [];
  const event = (socket: WebSocketRoute, type: string, fields: object = {}) => socket.send(JSON.stringify({ type, item_id: 'shared-id', ...fields }));
  const complete = (socket: WebSocketRoute, transcript: string) =>
    event(socket, 'conversation.item.input_audio_transcription.completed', { transcript });
  await page.routeWebSocket('wss://api.openai.com/v1/realtime?intent=transcription', socket => {
    const connection = { socket, voice: 0, silence: 0, commits: 0, closed: false };
    const session = connections.push(connection);
    socket.onClose(() => { connection.closed = true; });
    socket.onMessage(data => {
      const { type, audio } = JSON.parse(String(data));
      if (type === 'input_audio_buffer.append') {
        if (Buffer.from(audio, 'base64').some(byte => byte !== 0)) connection.voice++;
        else connection.silence++;
      } else if (type === 'input_audio_buffer.commit') {
        connection.commits++;
        event(socket, 'input_audio_buffer.committed');
        if (session === 2) complete(socket, 'Second session.');
      }
    });
  });
  await openTranscriptions(page, 'OpenAI', [{ id: model, type: 'transcription', tags: ['realtime'] }]);
  await chooseModel(page, model);
  await page.evaluate(() => {
    const RoutedWebSocket = window.WebSocket;
    window.WebSocket = class extends RoutedWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (String(url).startsWith('wss://api.openai.com')) {
          const html = document.documentElement;
          html.dataset.transcriptionAuth = [html.dataset.transcriptionAuth, (protocols as string[])[1]].filter(Boolean).join(',');
        }
      }
    };
  });
  await page.clock.install();
  await start(page).click();
  await expect.poll(() => connections[0]?.voice ?? 0).toBeGreaterThan(0);
  const first = connections[0];
  event(first.socket, 'conversation.item.input_audio_transcription.delta', { delta: 'First session in progress.' });
  await expect(preview(page)).toContainText('First session in progress.');
  try {
    await page.clock.fastForward(54 * 60_000);
    expect(secrets).toBe(1);
    await page.clock.fastForward(2 * 60_000);
    await expect.poll(() => secrets).toBe(2);
    const framesBeforeRetry = first.voice;
    await expect.poll(() => first.voice).toBeGreaterThan(framesBeforeRetry);
    expect(first.commits).toBe(0);
    await expect(stop(page)).toBeEnabled();

    await page.clock.fastForward(21_000);
    await expect.poll(() => secrets).toBe(3);
    await mute(page).click();
    await expect.poll(() => first.silence).toBeGreaterThan(0);
    expect(connections).toHaveLength(1);
    expect(first.closed).toBe(false);
    allowReplacement.resolve();
    await expect.poll(() => first.commits).toBe(1);
    await expect.poll(() => connections[1]?.silence ?? 0).toBeGreaterThan(0);
    const second = connections[1];
    const framesAtSwitch = first.voice + first.silence;
    expect(second.voice).toBe(0);
    expect(first.closed).toBe(false);
    await expect(unmute(page)).toBeEnabled();
    await expect(cancelLive(page)).toHaveCount(0);
    await unmute(page).click();
    await expect.poll(() => second.voice).toBeGreaterThan(0);
    expect(first.voice + first.silence).toBe(framesAtSwitch);
    await expect(page.locator('html')).toHaveAttribute('data-transcription-auth',
      'openai-insecure-api-key.fixture-ephemeral-1,openai-insecure-api-key.fixture-ephemeral-3');

    event(second.socket, 'conversation.item.input_audio_transcription.delta', { delta: 'Second session in progress.' });
    complete(first.socket, 'First session.');
    await expect(preview(page)).toContainText('First session. Second session in progress.');
    await expect.poll(() => first.closed).toBe(true);

    await page.clock.fastForward(renewal);
    await expect.poll(() => secrets).toBe(4);
    await stop(page).click();
    await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
    await expect.poll(() => second.closed).toBe(true);
    await page.getByRole('tab', { name: 'Finished', exact: true }).click();
    await expect(page.getByRole('tabpanel', { name: 'Finished' }).getByText('First session. Second session.', { exact: true })).toHaveCount(1);
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally {
    allowReplacement.resolve();
    allowNextRenewal.resolve();
  }
});

for (const modelId of ['gemini-transcribe-live-1', 'gemini-3.5-transcribe-live'])
test(`${modelId} waits for setup, streams PCM, and saves the final Smart edit and usage`, async ({ page }) => {
  await mockAudio(page);
  const model = `google/${modelId}`;
  const setup = { model: `models/${modelId}`, generationConfig: { responseModalities: ['TEXT'] },
    inputAudioTranscription: { languageCodes: ['nl-NL'], customVocabulary: ['Streaik', 'Gemini'], mode: 'SMART' } };
  const token = 'auth_tokens/temporary-google-token';
  await page.route(`**/gateway/api/realtime/token/${model}`, async route => {
    expect(await route.request().headerValue('x-google-key')).toBe('fixture-provider-key');
    expect(route.request().postDataJSON()).toEqual({ sessionConfig: { providerOptions: { google: { uses: 1, bidiGenerateContentSetup: setup } } } });
    await route.fulfill({ json: { token, url: googleSocket, expiresAt: Math.floor(Date.now() / 1000) + 60 } });
  });
  let acknowledge: (() => void) | undefined, frames = 0, ended = false, closed = false;
  await page.routeWebSocket(`${googleSocket}?access_token=${encodeURIComponent(token)}`, socket => {
    socket.onClose(() => { closed = true; });
    const send = (serverContent: object, usageMetadata?: object) => socket.send(JSON.stringify({ serverContent, usageMetadata }));
    socket.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.setup) {
        expect(message.setup).toEqual(setup);
        acknowledge = () => socket.send(Buffer.from('{"setupComplete":{}}'));
      } else if (message.realtimeInput?.audio) {
        expect(message.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000');
        expect(Buffer.from(message.realtimeInput.audio.data, 'base64').length).toBeGreaterThan(0);
        if (++frames === 1) {
          send({ inputTranscription: { text: 'Eerste zin.' } });
          const first = { promptTokenCount: 100, responseTokenCount: 10, totalTokenCount: 110 };
          send({ turnComplete: true }, first);
          send({ turnComplete: true }, first);
          send({ interimInputTranscription: { text: 'Concept' }, outputTranscription: { text: 'Not the microphone' },
            modelTurn: { parts: [{ text: 'Not a transcript' }] } });
        }
      } else if (message.realtimeInput?.audioStreamEnd) {
        ended = true;
        send({ inputTranscription: { text: 'Tweede zin.', languageCode: 'nl-NL' } });
        send({ turnComplete: true }, { promptTokenCount: 200, responseTokenCount: 20, totalTokenCount: 220 });
      } else throw new Error('Unexpected message in transcription-only session.');
    });
  });
  await openTranscriptions(page, 'Google', [
    { id: 'google/gemini-2.5-flash-native-audio-preview', type: 'audio', tags: ['realtime'] },
    { id: model, type: 'transcription', tags: ['realtime'], pricing: { input: '0.0000025', output: '0.000015' } },
  ]);
  await chooseModel(page, model);
  await expect(start(page)).toBeEnabled();
  await page.getByRole('button', { name: 'Transcription settings' }).click();
  await page.getByLabel('Language codes').fill('nl-NL');
  await page.getByLabel('Custom vocabulary').fill('Streaik, Gemini');
  await page.getByLabel('Transcription mode').selectOption('SMART');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await start(page).click();
  await expect.poll(() => !!acknowledge).toBe(true);
  await expect(page.getByText('Connecting microphone…', { exact: true })).toBeVisible();
  expect(frames).toBe(0);
  acknowledge?.();
  await expect(preview(page)).toContainText('Eerste zin. Concept');
  await expect(preview(page)).not.toContainText('Not the microphone');
  await stop(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect(preview(page)).toContainText('Tweede zin.');
  await expect(preview(page)).not.toContainText('Eerste zin.');
  await expect.poll(() => ended && closed).toBe(true);
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Finished' }).getByText('Tweede zin.', { exact: true })).toBeVisible();
  const saved = () => page.evaluate(model => new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open('streaik-transcriptions', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const read = open.result.transaction('transcripts').objectStore('transcripts').getAll();
      read.onsuccess = () => { resolve(read.result.find(row => row.model === model)?.transcript.providerMetadata); open.result.close(); };
      read.onerror = () => { reject(read.error); open.result.close(); };
    };
  }), model);
  const metadata = { ...(modelId === 'gemini-transcribe-live-1' && { gateway: { cost: expect.closeTo(0.0012, 10) } }), google: {
    turns: [{ promptTokenCount: 100, responseTokenCount: 10, totalTokenCount: 110 }, { promptTokenCount: 200, responseTokenCount: 20, totalTokenCount: 220 }],
    usage: { promptTokens: 300, completionTokens: 30, totalTokens: 330 },
  } };
  await expect.poll(saved).toEqual(metadata);
  await page.reload();
  await expect.poll(saved).toEqual(metadata);
});

test('Google Live Transcribe rejects untrusted socket targets, cleans up on cancel, and retains confirmed text on disconnect', async ({ page }) => {
  await mockAudio(page);
  let valid = false;
  const token = 'auth_tokens/cancel-test';
  await page.route(`**/gateway/api/realtime/token/${googleModel}`, route => route.fulfill({ json: {
    token, expiresAt: Math.floor(Date.now() / 1000) + 60, url: valid ? googleSocket : `${googleSocket}?unexpected=true`,
  } }));
  let sockets = 0, closed = false;
  await page.routeWebSocket(`${googleSocket}**`, socket => {
    sockets++;
    socket.onClose(() => { closed = true; });
    if (sockets === 1) return; // Leave the first setup pending so the user can cancel it.
    socket.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.setup) socket.send(JSON.stringify({ setupComplete: {} }));
      if (!message.realtimeInput?.audio) return;
      socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'Confirmed before disconnect' },
        interimInputTranscription: { text: 'Unconfirmed before disconnect' } } }));
      socket.close({ code: 1011 });
    });
  });
  await openTranscriptions(page, 'Google', [{ id: googleModel, type: 'transcription', tags: ['realtime'] }]);
  await chooseModel(page, googleModel);
  await start(page).click();
  await expect(page.getByRole('alert')).toContainText('did not return a valid microphone session credential');
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  expect(sockets).toBe(0);

  valid = true;
  await start(page).click();
  await expect.poll(() => sockets).toBe(1);
  await expect(cancelLive(page).locator('.chat-spinner')).toBeVisible();
  await expect(cancelLive(page)).toHaveAttribute('aria-busy', 'true');
  await expect(stop(page)).toHaveCount(0);
  await cancelLive(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect.poll(() => closed).toBe(true);
  await expect(start(page)).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await start(page).click();
  await expect(page.getByRole('alert')).toContainText('Google microphone transcription disconnected');
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await page.getByRole('tab', { name: 'Finished', exact: true }).click();
  const finished = page.getByRole('tabpanel', { name: 'Finished' });
  await expect(finished.getByText('Confirmed before disconnect', { exact: true })).toBeVisible();
  await expect(finished).not.toContainText('Unconfirmed before disconnect');
});

async function watchRecordedAudio(page: Page) {
  await page.addInitScript(() => {
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (timeslice?: number) {
      delete document.documentElement.dataset.audioRecorded;
      this.addEventListener('dataavailable', event => {
        if (event.data.size) document.documentElement.dataset.audioRecorded = 'yes';
      });
      return start.call(this, timeslice);
    };
  });
}

test('Dictate warns, records only on confirmation, submits on Stop, and keeps a failed recording for retry', async ({ page }) => {
  await mockAudio(page);
  await watchRecordedAudio(page);
  let uploads = 0;
  await page.route('**/gateway/api/transcriptions', async route => {
    expect(await route.request().headerValue('x-openai-key')).toBe('fixture-provider-key');
    const request = route.request().postDataJSON();
    expect(request.model).toBe(batchModel);
    expect(request.mediaType).toMatch(/^audio\/(webm|mp4|ogg)$/);
    expect(Buffer.from(request.audio, 'base64').length).toBeGreaterThan(0);
    if (++uploads === 1) return route.fulfill({ status: 502 });
    await route.fulfill({ json: { text: 'Finished dictation' } });
  });
  await openTranscriptions(page);
  await chooseRoute(page, '/api/transcriptions/stream');
  const dictate = page.getByRole('button', { name: 'Dictate', exact: true });
  const warning = page.getByRole('dialog', { name: 'Dictate is for short messages' });
  await dictate.click();
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(warning).not.toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-track', 'active');
  expect(uploads).toBe(0);

  await dictate.click();
  await warning.getByLabel('Do not show again').check();
  await warning.getByRole('button', { name: 'Continue recording' }).click();
  await expect(page.getByText('Recording dictation…', { exact: true })).toBeVisible();
  await expect(start(page)).toBeDisabled();
  await expect(page.locator('html')).toHaveAttribute('data-audio-recorded', 'yes');
  expect(uploads).toBe(0);
  await page.getByRole('button', { name: 'Stop Dictate' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  await expect(page.getByRole('list', { name: 'Audio attachments' }).getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const recordedCard = page.getByRole('tabpanel', { name: 'Finished' }).getByRole('article');
  await expect(recordedCard.getByText('Finished dictation', { exact: true })).toBeVisible();
  await expect(recordedCard.locator('audio')).toHaveCount(0);
  expect(uploads).toBe(2);

  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Images', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Transcriptions', exact: true }).click();
  await page.evaluate(() => { document.documentElement.dataset.denyMic = 'true'; });
  await dictate.click();
  await expect(warning).not.toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Allow microphone access');
  expect(uploads).toBe(2);

  await page.evaluate(() => { delete document.documentElement.dataset.denyMic; });
  await dictate.click();
  await expect(page.getByText('Recording dictation…', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Images', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-track', 'stopped');
  expect(uploads).toBe(2);
});
