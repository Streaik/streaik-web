import type { Locator, Page } from '@playwright/test';

export async function selectDropdown(page: Page, field: Locator, name: string) {
  await field.click();
  await page.getByRole('option', { name, exact: true }).click();
}

const themeLabels: Record<string, string> = {
  shadcn: 'shadcn',
  html: 'HTML',
  fluent: 'Fluent',
  bootstrap: 'Bootstrap',
  material: 'Material UI',
  antdesign: 'Ant Design',
};

export function selectTheme(page: Page, field: Locator, theme: string) {
  return selectDropdown(page, field, themeLabels[theme]);
}
