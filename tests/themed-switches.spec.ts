import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { selectKeyProvider } from './provider-key-picker';

const themes = ['html', 'fluent', 'shadcn', 'bootstrap', 'antdesign'] as const;

async function expectThemedSwitch(control: Locator, theme: typeof themes[number]) {
  if (theme === 'html') {
    await expect(control).toHaveAttribute('type', 'checkbox');
    await expect(control).not.toHaveAttribute('role', 'switch');
    await expect(control).toHaveCSS('appearance', 'auto');
  } else if (theme === 'fluent') {
    await expect(control).toHaveClass(/\bfui-Switch__input\b/);
  } else if (theme === 'bootstrap') {
    await expect(control).toHaveAttribute('type', 'checkbox');
    await expect(control).toHaveClass(/\bform-check-input\b/);
    await expect(control).toHaveCSS('appearance', 'none');
  } else if (theme === 'antdesign') {
    await expect(control).toHaveClass(/\bant-switch\b/);
  } else {
    await expect(control).toHaveClass(/\bshadcn-switch\b/);
    await expect(control.locator('.shadcn-switch-thumb')).toBeVisible();
  }
}

for (const theme of themes) {
  test(`${theme} renders on/off settings with its own control`, async ({ page }) => {
    await page.addInitScript(theme => localStorage.setItem('streaik.theme', theme), theme);
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [{ id: 'openai/gpt-4.1-mini' }] } }));
    await page.goto('/');

    const role = theme === 'html' ? 'checkbox' : 'switch';
    await page.getByRole('button', { name: 'Account menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('tab', { name: 'Theme', exact: true }).click();
    if (theme === 'bootstrap') await expect(page.locator('.streaik-theme')).toHaveAttribute('data-bs-theme', /^(light|dark)$/);
    else if (theme === 'antdesign') await expect(page.locator('.streaik-theme')).toHaveAttribute('data-theme', 'antdesign');
    else {
      const themeName = { html: 'HTML', fluent: 'Fluent', shadcn: 'shadcn' }[theme];
      await expect(settings.getByRole('group', { name: `${themeName} settings`, exact: true })).toBeVisible({ timeout: 15_000 });
    }
    await settings.getByRole('tab', { name: 'Model Context', exact: true }).click();
    const disabled = settings.getByRole('tabpanel', { name: 'Client', exact: true }).getByRole(role, { name: 'URL', exact: true });
    await expectThemedSwitch(disabled, theme);
    await expect(disabled).toBeDisabled();
    await expect(disabled).toHaveAccessibleDescription('URL elicitation is not supported yet.');

    await settings.getByRole('tab', { name: 'API keys', exact: true }).click();
    const keys = settings.getByRole('tabpanel', { name: 'API keys', exact: true });
    await keys.getByRole('button', { name: 'Add API key', exact: true }).click();
    await selectKeyProvider(keys, 'OpenAI');
    await keys.getByLabel('API key', { exact: true }).fill('test-openai-key');
    await keys.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(keys.getByRole('status')).toHaveText('Provider key saved.');
    await settings.getByRole('button', { name: 'Close', exact: true }).click();

    const model = page.getByRole('button', { name: 'Model', exact: true });
    await expect(model).toBeEnabled();
    if (await model.textContent() !== 'gpt-4.1-mini') {
      await model.click();
      await page.getByRole('option', { name: 'gpt-4.1-mini', exact: true }).click();
    }

    const chatSettings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const openChatSettings = () => page.getByRole('button', { name: 'Chat settings', exact: true }).click();
    const openTab = (name: string) => chatSettings.getByRole('tab', { name, exact: true }).click();
    await openChatSettings();
    await openTab('Tools (1)');
    if (theme === 'bootstrap') {
      await openTab('Choice');
      const toolChoice = chatSettings.getByRole('radiogroup', { name: 'Tool choice', exact: true });
      const automatic = toolChoice.getByRole('radio', { name: 'Automatic', exact: true });
      const none = toolChoice.getByRole('radio', { name: 'None', exact: true });
      await expect(automatic).toBeChecked();
      await automatic.press('ArrowRight');
      await expect(none).toBeChecked();
      await none.press('ArrowLeft');
      await expect(automatic).toBeChecked();
    }
    await openTab('Local');
    const tools = chatSettings.getByRole('tabpanel', { name: /^Local(?: \(\d+\))?$/ });
    const ai = tools.getByRole(role, { name: 'Artificial Intelligence', exact: true });
    await expectThemedSwitch(ai, theme);
    await expect(ai).not.toBeChecked();
    await ai.press('Space');
    await expect(ai).toBeChecked();
    await tools.locator('label').getByText('Artificial Intelligence', { exact: true }).click();
    await expect(ai).not.toBeChecked();
    await ai.click();
    await expect(ai).toBeChecked();

    await openTab('Configuration');
    const config = chatSettings.getByRole('tabpanel', { name: 'Configuration', exact: true });
    await expectThemedSwitch(config.getByRole(role, { name: 'Search for All tools', exact: true }), theme);
    const method = 'Method for All tools';
    const callers = config.getByRole('button', { name: method, exact: true });
    await callers.press('ArrowDown');
    const list = config.getByRole('listbox', { name: method, exact: true });
    await expect(list).toBeFocused();
    await expect(config.getByRole('searchbox')).toHaveCount(0);
    const direct = list.getByRole('option', { name: 'Direct', exact: true });
    const code = list.getByRole('option', { name: 'Code', exact: true });
    await list.press('Enter');
    await expect(direct).toHaveAttribute('aria-selected', 'true');
    await list.press('ArrowDown');
    await expect(list).toHaveAttribute('aria-activedescendant', (await code.getAttribute('id'))!);
    await list.press('Space');
    await expect(code).toHaveAttribute('aria-selected', 'true');
    await list.press('Escape');
    await expect(callers).toBeFocused();
    await expect(callers).toHaveText('Direct, Code');

    await openTab('OpenAI');
    const provider = chatSettings.getByRole('tabpanel', { name: 'OpenAI', exact: true });
    const reasoning = provider.getByRole(role, { name: 'Include encrypted reasoning', exact: true });
    await expectThemedSwitch(reasoning, theme);
    await expect(reasoning).toBeChecked();
    await reasoning.press('Space');
    await expect(reasoning).not.toBeChecked();
    await chatSettings.getByRole('button', { name: /^(Close|Save)$/ }).click();

    await openChatSettings();
    await openTab('Tools (2)');
    await openTab('Local (1)');
    await expect(ai).toBeChecked();
    await openTab('OpenAI');
    await expect(reasoning).not.toBeChecked();
  });

  test(`${theme} toggles an Installed Model Context card from its header`, async ({ page }) => {
    const releaseConnection = Promise.withResolvers<void>();
    await page.addInitScript(theme => localStorage.setItem('streaik.theme', theme), theme);
    await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
    await page.route('**/test-mcp-registry*', route => route.fulfill({ json: { servers: [] } }));
    await page.route('**/test-mcp-theme', async route => {
      await releaseConnection.promise;
      await route.fulfill({ status: 503, body: 'Server unavailable' });
    });
    await page.goto('http://localhost:15175/');

    await page.getByRole('button', { name: 'Add to message', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Model Context', exact: true }).press('ArrowRight');
    await page.getByRole('menuitem', { name: 'More…', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Model Context', exact: true });
    await dialog.getByRole('tab', { name: 'Installed', exact: true }).click();
    const installed = dialog.getByRole('tabpanel', { name: 'Installed', exact: true });
    await dialog.getByRole('button', { name: 'Add by URL', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Add MCP server', exact: true });
    const title = 'Theme MCP fixture';
    await editor.getByLabel('Name', { exact: true }).fill(title);
    await editor.getByLabel('URL', { exact: true }).fill(new URL('/test-mcp-theme', page.url()).href);
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor).toBeHidden();

    const header = installed.getByRole('article').locator('.mcp-card-header');
    const control = header.getByRole(theme === 'html' ? 'checkbox' : 'switch', { name: title, exact: true });
    await expect(header.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(control).toBeVisible();
    await expectThemedSwitch(control, theme);
    if (theme === 'fluent') await expect(header.locator('.fui-Switch__indicator')).toBeVisible();
    await expect(control).not.toBeChecked();
    const spinner = installed.locator('.mcp-card-footer .chat-spinner');
    try {
      await control.press('Space');
      await expect(control).toBeFocused();
      await expect(control).toBeChecked();
      await expect(control).toHaveAccessibleDescription('Connecting…');
      await expect(spinner).toBeVisible();
    } finally {
      releaseConnection.resolve();
    }
    await expect(control).toHaveAccessibleDescription('Could not connect. Turn the server off and back on to retry.');
    await expect(spinner).toHaveCount(0);
    await control.click();
    await expect(control).not.toBeChecked();
    await expect(control).not.toHaveAttribute('aria-describedby');
  });
}
