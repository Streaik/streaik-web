import { expect, test } from '@playwright/test';

test('Entra offers Azure skill uploads even with empty model and skill catalogs', async ({ page }) => {
  const site = 'http://localhost:15174';
  await page.route(url => url.origin === site && url.pathname === '/src/auth.ts', route => route.fulfill({
    contentType: 'application/javascript',
    body: `export const readMcpScopes = () => undefined;
      export async function createEntraAuth() {
        const account = { homeAccountId: 'azure-skill-fixture', environment: 'test', tenantId: 'test', username: 'test@example.test' };
        return { getAccount: () => account, headers: () => ({ Authorization: 'Bearer fixture-entra' }),
          signIn: async () => account, signOut: async () => {} };
      }`,
  }));
  await page.route('**/gateway/v1/models', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/gateway/api/skills/upload-targets', async route => {
    expect(await route.request().headerValue('authorization')).toBe('Bearer fixture-entra');
    expect(await route.request().headerValue('x-azure-key')).toBeNull();
    await route.fulfill({ json: { providers: ['azure'] } });
  });
  await page.route(/\/gateway\/v1\/skills(?:\?.*)?$/, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: [], has_more: false } });
    expect(await route.request().headerValue('authorization')).toBe('Bearer fixture-entra');
    expect(await route.request().headerValue('x-streaik-provider')).toBe('azure');
    expect(await route.request().headerValue('x-azure-key')).toBeNull();
    expect(await route.request().headerValue('content-type')).toMatch(/^multipart\/form-data; boundary=/);
    await route.fulfill({ json: { id: 'azure/skill_fixture', name: 'azure-notes', description: 'Take notes.' } });
  });

  await page.goto(site);
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Create skill' });
  await create.getByLabel('Name', { exact: true }).fill('azure-notes');
  await create.getByLabel('Description', { exact: true }).fill('Take notes.');
  await create.getByRole('tab', { name: 'SKILL.md' }).click();
  await create.getByRole('textbox', { name: 'Instructions', exact: true }).fill('Write down useful notes.');
  await create.getByRole('button', { name: 'Create', exact: true }).click();
  const local = page.getByRole('article', { name: 'azure-notes' });
  await local.getByRole('button', { name: 'More actions for azure-notes' }).click();
  await page.getByRole('menuitem', { name: 'Upload to…' }).click();
  const upload = page.getByRole('dialog', { name: 'Upload skill' });
  await upload.getByRole('combobox', { name: 'Destination provider' }).selectOption('azure');
  await upload.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByText('Uploaded azure-notes as azure/skill_fixture.')).toBeVisible();
});
