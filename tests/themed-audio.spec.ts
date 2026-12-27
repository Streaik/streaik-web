import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { faviconEndpoint, iconResponse } from './icon-fixtures';
import { selectDropdown, selectTheme } from './settings-dropdown';

const themes = {
  shadcn: 'shadcn-button', html: 'ui-button', fluent: 'fui-Button',
  material: 'MuiButton-root', bootstrap: 'btn', antdesign: 'ant-btn',
} as const;
type Theme = keyof typeof themes;
const title = 'Audio fixture';

function silence(seconds: number) {
  const rate = 8000, bytes = seconds * rate * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
  return wav;
}

async function openSpeech(page: Page, theme: Theme, scheme: 'light' | 'dark') {
  await page.addInitScript(({ theme, scheme }) => {
    localStorage.setItem('streaik.theme', theme);
    localStorage.setItem('streaik.color-mode', scheme);
  }, { theme, scheme });
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route(faviconEndpoint, route => route.fulfill(iconResponse));
  await page.route('**/seed-audio-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('/seed-audio-fixture');
  await page.evaluate(({ title, base64 }) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('streaik-speech', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('clips');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('clips', 'readwrite');
      const scope = JSON.stringify([new URL('/gateway/api/chat', location.href).href, 'byok']);
      const wav = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      tx.objectStore('clips').put({ id: 'fixture', model: 'openai/gpt-4o-mini-tts', title, format: 'wav',
        timestamp: '2026-01-01T10:00:00Z', audio: new Blob([wav], { type: 'audio/wav' }) }, [scope, 'fixture']);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), { title, base64: silence(12).toString('base64') });
  await page.goto('/speech');
  const player = page.getByRole('group', { name: title, exact: true });
  const audio = page.locator('.speech-clip audio');
  // The first visit may have to compile and load the selected theme adapter.
  await expect(player).toBeVisible({ timeout: 20_000 });
  return { player, audio };
}

for (const theme of Object.keys(themes) as Theme[]) for (const scheme of ['light', 'dark'] as const) {
  test(`shared audio controls work in ${theme} (${scheme})`, async ({ page }) => {
    const { player, audio } = await openSpeech(page, theme, scheme);
    const play = player.getByRole('button', { name: 'Play', exact: true });
    const seek = player.getByRole('slider', { name: 'Seek', exact: true });
    const volume = player.getByRole('slider', { name: 'Volume', exact: true });
    const speed = player.getByRole('combobox', { name: 'Playback speed', exact: true });
    await expect(play).toHaveClass(new RegExp(`\\b${themes[theme]}\\b`));
    if (theme === 'html') await expect(play).toHaveAttribute('data-html-variant', 'subtle');
    await expect(seek).toHaveCSS('color-scheme', scheme);
    await expect(player.getByText('0:00 / 0:12', { exact: true })).toBeVisible();
    await expect(audio).toHaveCount(1);
    await expect(audio).toHaveJSProperty('controls', false);
    await expect(audio).toBeHidden();

    await play.press('Space');
    await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.currentTime)).toBeGreaterThan(0);
    await player.getByRole('button', { name: 'Pause', exact: true }).press('Space');
    await expect(audio).toHaveJSProperty('paused', true);

    await expect(seek).toBeEnabled();
    await seek.fill('6');
    await expect(audio).toHaveJSProperty('currentTime', 6);
    await expect(player.getByText('0:06 / 0:12', { exact: true })).toBeVisible();
    await seek.press('Home');
    await expect(audio).toHaveJSProperty('currentTime', 0);

    await volume.press('ArrowLeft');
    await expect(audio).toHaveJSProperty('volume', .95);
    await expect(volume).toHaveAttribute('aria-valuetext', '95%');
    if (theme === 'shadcn') await selectDropdown(page, speed, '1.5×');
    else if (theme === 'antdesign') {
      await speed.click();
      await speed.press('ArrowDown');
      await speed.press('ArrowDown');
      await speed.press('Enter');
    } else await speed.selectOption('1.5');
    await expect(audio).toHaveJSProperty('playbackRate', 1.5);

    await page.setViewportSize({ width: 360, height: 720 });
    const bounds = (await player.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(360);
    for (const control of [play, seek, volume, speed]) {
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThan(0);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    }
  });
}

test('switching themes preserves the native element and its playback settings', async ({ page }) => {
  const { player, audio } = await openSpeech(page, 'html', 'dark');
  const original = await audio.elementHandle();
  const seek = player.getByRole('slider', { name: 'Seek' });
  await seek.fill('6');
  await player.getByRole('slider', { name: 'Volume' }).fill('0.4');
  await player.getByRole('combobox', { name: 'Playback speed' }).selectOption('0.75');

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('tab', { name: 'Theme', exact: true }).click();
  await selectTheme(page, settings.getByRole('combobox', { name: 'Theme', exact: true }), 'bootstrap');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  await expect(player.getByRole('button', { name: 'Play' })).toHaveClass(/\bbtn\b/);
  expect(await audio.evaluate((node, previous) => node === previous, original)).toBe(true);
  await expect(audio).toHaveJSProperty('currentTime', 6);
  await expect(audio).toHaveJSProperty('volume', .4);
  await expect(audio).toHaveJSProperty('playbackRate', .75);
});

test('rejected playback exposes native controls on the same element, then a new source can enhance again', async ({ page }) => {
  const { player, audio } = await openSpeech(page, 'html', 'dark');
  const original = await audio.elementHandle();
  await expect(player.getByText('0:00 / 0:12', { exact: true })).toBeVisible();
  await audio.evaluate(node => Object.defineProperty(node, 'play', { configurable: true,
    value: () => Promise.reject(new DOMException('Playback prevented for this fixture.', 'NotAllowedError')) }));
  await player.getByRole('button', { name: 'Play' }).click();
  await expect(player).toHaveCount(0);
  await expect(audio).toBeVisible();
  await expect(audio).toHaveJSProperty('controls', true);
  expect(await audio.evaluate((node, previous) => node === previous, original)).toBe(true);

  await audio.evaluate((node: HTMLAudioElement, base64) => {
    Reflect.deleteProperty(node, 'play');
    node.src = `data:audio/wav;base64,${base64}`;
  }, silence(3).toString('base64'));
  await expect(player.getByText('0:00 / 0:03', { exact: true })).toBeVisible();
  await expect(audio).toHaveJSProperty('controls', false);
});

test('hardware-controlled volume does not hide the rest of the player', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'volume', { get: () => 1, set: () => {} });
  });
  const { player, audio } = await openSpeech(page, 'html', 'light');
  await expect(player.getByRole('slider', { name: 'Volume' })).toHaveCount(0);
  await expect(player.getByRole('slider', { name: 'Seek' })).toBeEnabled();
  await player.getByRole('combobox', { name: 'Playback speed' }).selectOption('2');
  await expect(audio).toHaveJSProperty('playbackRate', 2);
});
