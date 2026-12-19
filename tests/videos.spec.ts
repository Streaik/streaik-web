import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { selectKeyProvider } from './provider-key-picker';
import { recordVideoFixture } from './video-fixtures';

const model = 'google/veo-3.1-generate';
const openVideos = (page: Page) => page.getByRole('button', { name: 'Videos', exact: true }).click();
const videoPrompt = (page: Page) => page.getByRole('textbox', { name: 'Video prompt' });
const composer = (page: Page) => page.getByRole('form', { name: 'Video composer' });
const send = (page: Page) => composer(page).getByRole('button', { name: 'Send', exact: true });

async function chooseModel(page: Page) {
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('option', { name: 'Veo', exact: true }).click();
}

async function openSettings(page: Page) {
  await composer(page).getByRole('button', { name: 'Video settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog.getByRole('tab', { name: 'General', exact: true })).toHaveAttribute('aria-selected', 'true');
  return dialog;
}

async function openFilesMenu(page: Page) {
  await composer(page).getByRole('button', { name: 'Add attachments' }).click();
  await page.getByRole('menu', { name: 'Add attachments', exact: true }).getByRole('menuitem', { name: 'Files', exact: true }).click();
  return page.getByRole('menu', { name: 'Files', exact: true });
}

async function mockCatalog(page: Page) {
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [
    { id: 'google/gemini-flash', name: 'Gemini Flash', type: 'language' },
    { id: 'google/imagen-4', name: 'Imagen', type: 'image' },
    { id: model, name: 'Veo', type: 'video' },
  ] } }));
  await page.route('**/gateway/v1/skills?*', route => route.fulfill({ json: { data: [], has_more: false } }));
}

async function addKey(page: Page) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'API keys' }).click();
  await settings.getByRole('button', { name: 'Add API key' }).click();
  await selectKeyProvider(settings, 'Google');
  await settings.getByLabel('API key', { exact: true }).fill('fixture-video-key');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings.getByRole('status')).toHaveText('Provider key saved.');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
}

test('a pending video resumes after reload and its playable result is saved', async ({ page }) => {
  await mockCatalog(page);
  const prompt = 'A paper boat on a pond';
  let submissions = 0;
  let checks = 0;
  let clip: string | undefined;
  await page.route('**/gateway/api/videos', async route => {
    expect(route.request().method()).toBe('POST');
    expect(await route.request().headerValue('X-Google-Key')).toBe('fixture-video-key');
    expect(route.request().postDataJSON()).toEqual({ model, prompt });
    submissions++;
    return route.fulfill({ json: { operation: 'google/protected_ref' } });
  });
  await page.route('**/gateway/api/videos/google/protected_ref', async route => {
    expect(route.request().method()).toBe('GET');
    expect(await route.request().headerValue('X-Google-Key')).toBe('fixture-video-key');
    checks++;
    return route.fulfill({ json: clip ? { status: 'completed', videos: [{ type: 'base64', data: clip, mediaType: 'video/webm' }] } : { status: 'pending' } });
  });
  await page.goto('/');
  await addKey(page);
  await openVideos(page);
  await expect(page.getByRole('region', { name: 'My videos', exact: true })).toBeAttached();
  await expect(page.getByRole('heading', { name: 'My videos', exact: true })).toHaveCount(0);
  await expect(page.getByText('No videos yet.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Model', exact: true })).toHaveText('Select a model');
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await expect(page.getByRole('listbox', { name: 'Model', exact: true }).getByRole('option')).toHaveText(['Veo']);
  await page.getByRole('option', { name: 'Veo', exact: true }).click();
  await expect(composer(page).getByRole('button', { name: 'Add attachments' })).toBeVisible();
  await videoPrompt(page).fill(`  ${prompt}  `);
  await send(page).click();
  await expect(page.getByText('Generating video…', { exact: true })).toBeVisible();
  await expect(page.locator('.video-preview.image-shimmer')).toBeVisible();
  await expect.poll(() => checks).toBeGreaterThanOrEqual(1);
  const fixture = await recordVideoFixture(page);

  await page.reload();
  await openVideos(page);
  await expect(page.getByText('Waiting for the gateway…')).toBeVisible();
  await expect(page.getByText(prompt, { exact: true })).toBeVisible();
  const beforeResume = checks;
  clip = fixture;
  await addKey(page);
  const player = page.locator('video[aria-label="Generated video"]');
  await expect(player).toBeVisible();
  await expect(player).toHaveJSProperty('controls', true);
  await expect.poll(() => player.evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(32);
  await expect(page.locator('.video-preview.image-shimmer')).toHaveCount(0);
  expect(checks).toBe(beforeResume + 1);
  expect(submissions).toBe(1);

  await page.reload();
  await openVideos(page);
  await expect.poll(() => player.evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(32);
  expect(checks).toBe(beforeResume + 1);
  expect(submissions).toBe(1);
});

test('transient status errors retry without a new submission; terminal failures stop the shimmer', async ({ page }) => {
  await page.clock.install();
  await mockCatalog(page);
  let checks = 0;
  await page.route('**/gateway/api/videos', route => route.fulfill({ json: { operation: 'google/failing_ref' } }));
  await page.route('**/gateway/api/videos/google/failing_ref', route => ++checks === 1
    ? route.fulfill({ status: 503 }) : route.fulfill({ json: { status: 'error', error: 'Provider could not finish this video.' } }));
  await page.goto('/');
  await addKey(page);
  await openVideos(page);
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('option', { name: 'Veo', exact: true }).click();
  await videoPrompt(page).fill('A windy night');
  await send(page).click();
  await expect(page.getByText('Could not check video status. Retrying…')).toBeVisible();
  await expect(page.locator('.video-preview.image-shimmer')).toBeVisible();
  await page.clock.fastForward(10_100);
  await expect(page.getByRole('alert')).toHaveText('Provider could not finish this video.');
  await expect(page.locator('.video-preview.image-shimmer')).toHaveCount(0);
  await page.clock.fastForward(20_000);
  expect(checks).toBe(2);
  await page.reload();
  await openVideos(page);
  await expect(page.getByRole('alert')).toHaveText('Provider could not finish this video.');
});

test('settings and media are sent with each batch; settings and accepted jobs survive reload', async ({ page }) => {
  await mockCatalog(page);
  const bodies: Record<string, unknown>[] = [];
  await page.route('**/gateway/api/videos', route => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ json: { operation: `google/batch_${bodies.length}` } });
  });
  await page.route('**/gateway/api/videos/google/batch_*', route => route.fulfill({ json: { status: 'pending' } }));
  await page.goto('/files');
  const pickingLibrary = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files', exact: true }).click();
  await (await pickingLibrary).setFiles([
    { name: 'last.png', mimeType: 'image/png', buffer: Buffer.from([4, 5, 6]) },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not video media') },
  ]);
  await expect(page.getByRole('article', { name: 'last.png', exact: true })).toBeVisible();
  await addKey(page);
  await openVideos(page);
  await chooseModel(page);

  const files = await openFilesMenu(page);
  const choosingFile = page.waitForEvent('filechooser');
  await files.getByRole('menuitem', { name: 'Select', exact: true }).click();
  await (await choosingFile).setFiles({ name: 'first.png', mimeType: 'image/png', buffer: Buffer.from([1, 2, 3]) });
  await expect(composer(page).getByRole('button', { name: 'Remove first.png' })).toBeVisible();
  await (await openFilesMenu(page)).getByRole('menuitem', { name: 'Search', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Files', exact: true });
  await expect(picker.getByRole('checkbox', { name: /notes\.txt/ })).toHaveCount(0);
  await picker.getByRole('checkbox', { name: /last\.png/ }).check();
  await picker.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(composer(page).getByRole('button', { name: 'Remove last.png' })).toBeVisible();

  const add = composer(page).getByRole('button', { name: 'Add attachments' });
  await add.click();
  await page.getByRole('menuitem', { name: 'Link', exact: true }).click();
  const linkDialog = page.getByRole('dialog', { name: 'Link', exact: true });
  const url = 'https://media.example/clip.mp4?signature=abc';
  await linkDialog.getByLabel('URL').fill(url);
  await linkDialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(composer(page).getByRole('link', { name: 'media.example/clip.mp4' })).toHaveAttribute('href', url);
  await expect(add).toBeFocused();

  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array([7, 8, 9])], 'source.webm', { type: 'video/webm' }));
    return transfer;
  });
  await composer(page).dispatchEvent('drop', { dataTransfer });
  await expect(composer(page).getByRole('button', { name: 'Remove source.webm' })).toBeVisible();
  await composer(page).getByRole('button', { name: 'Remove source.webm' }).click();

  const settings = await openSettings(page);
  await expect(settings.getByRole('heading', { name: 'Format', exact: true })).toBeVisible();
  const properties = settings.locator('section').filter({ has: page.getByRole('heading', { name: 'Properties', exact: true }) });
  const frames = settings.locator('section').filter({ has: page.getByRole('heading', { name: 'Frames', exact: true }) });
  await expect(properties).toBeVisible();
  await expect(frames).toBeVisible();
  await expect(settings.getByRole('heading', { name: 'Video inputs' })).toHaveCount(0);
  await expect(settings.locator('datalist option[label="720p"]')).toHaveAttribute('value', '1280x720');
  await settings.getByLabel('Resolution', { exact: true }).fill('1280x720');
  await settings.getByLabel('Aspect ratio', { exact: true }).fill('16:9');
  await settings.getByLabel('Number of videos', { exact: true }).fill('5');
  await settings.getByLabel('Max videos per request', { exact: true }).fill('0');
  await settings.getByRole('button', { name: 'Save video settings' }).click();
  await expect(settings).toBeVisible();
  await settings.getByLabel('Max videos per request', { exact: true }).fill('2');
  await properties.getByLabel('Duration (seconds)').fill('5');
  await properties.getByLabel('Generate audio').selectOption('false');
  await frames.getByLabel('First frame', { exact: true }).setInputFiles({ name: 'opening.png', mimeType: 'image/png', buffer: Buffer.from([10, 11, 12]) });
  await frames.getByLabel('Last frame', { exact: true }).setInputFiles({ name: 'closing.png', mimeType: 'image/png', buffer: Buffer.from([13, 14, 15]) });
  await expect(frames.getByText('opening.png', { exact: true })).toBeVisible();
  await expect(frames.getByText('closing.png', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Save video settings' }).click();
  await expect(settings).toBeHidden();
  await expect(composer(page).getByText('opening.png', { exact: true })).toHaveCount(0);

  const prompt = 'Animate these frames';
  await videoPrompt(page).fill(prompt);
  await send(page).click();
  await expect(videoPrompt(page)).toHaveValue('');
  await expect(composer(page).getByRole('list', { name: 'Attachments' })).toHaveCount(0);
  expect(bodies).toEqual([2, 2, 1].map(n => ({
    model, prompt, n, resolution: '1280x720', aspectRatio: '16:9', duration: 5, generateAudio: false,
    inputReferences: [{ type: 'file', mediaType: 'image/png', data: 'AQID' }, { type: 'file', mediaType: 'image/png', data: 'BAUG' }, { type: 'url', url }],
    frameImages: [
      { frameType: 'first_frame', image: { type: 'file', mediaType: 'image/png', data: 'CgsM' } },
      { frameType: 'last_frame', image: { type: 'file', mediaType: 'image/png', data: 'DQ4P' } },
    ],
  })));
  await page.reload();
  await openVideos(page);
  await expect(page.getByText(prompt, { exact: true })).toHaveCount(3);
  const saved = await openSettings(page);
  await expect(saved.getByLabel('Resolution', { exact: true })).toHaveValue('1280x720');
  await expect(saved.getByLabel('Max videos per request', { exact: true })).toHaveValue('2');
  await expect(saved.getByText('opening.png', { exact: true })).toHaveCount(0);
  await saved.getByRole('button', { name: 'Restore defaults' }).click();
  await saved.getByRole('button', { name: 'Cancel' }).click();
  await expect((await openSettings(page)).getByLabel('Max videos per request', { exact: true })).toHaveValue('2');
});

test('a failed batch start leaves accepted jobs and the unsent draft intact', async ({ page }) => {
  await mockCatalog(page);
  const requests: number[] = [];
  await page.route('**/gateway/api/videos', route => {
    requests.push(route.request().postDataJSON().n);
    return requests.length === 1 ? route.fulfill({ json: { operation: 'google/accepted' } }) : route.fulfill({ status: 503 });
  });
  await page.route('**/gateway/api/videos/google/accepted', route => route.fulfill({ json: { status: 'pending' } }));
  await page.goto('/');
  await addKey(page);
  await openVideos(page);
  await chooseModel(page);
  const settings = await openSettings(page);
  await settings.getByLabel('Number of videos', { exact: true }).fill('5');
  await settings.getByLabel('Max videos per request', { exact: true }).fill('2');
  await settings.getByRole('button', { name: 'Save video settings' }).click();
  await videoPrompt(page).fill('A tree in the wind');
  await send(page).click();
  await expect(page.getByRole('alert')).toContainText('Started 1 of 3 video jobs. Sending again starts the full batch.');
  await expect(videoPrompt(page)).toHaveValue('A tree in the wind');
  await expect(page.getByText('Generating video…', { exact: true })).toHaveCount(1);
  expect(requests).toEqual([2, 2]);
  await page.reload();
  await openVideos(page);
  await expect(page.getByText('A tree in the wind', { exact: true })).toBeVisible();
  expect(requests).toEqual([2, 2]);
});
