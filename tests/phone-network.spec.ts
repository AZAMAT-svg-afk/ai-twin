import { expect, test } from '@playwright/test';

test('phone-sized browser registers and enters demo through the LAN server', async ({ page, request }) => {
  const origin = process.env.TWIN_LAN_ORIGIN;
  test.skip(!origin, 'Set TWIN_LAN_ORIGIN to the running Expo web address on your Wi-Fi network.');
  const hostname = new URL(origin!).hostname;
  const api = `http://${hostname}:4318/api`;
  test.setTimeout(90000);
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  const createdTokens: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin!);
    const demoReply = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/demo');
    await page.getByRole('button', { name: 'Посмотреть демо', exact: true }).click();
    const demo = await demoReply;
    expect(demo.ok()).toBe(true);
    createdTokens.push((await demo.json()).token);
    expect(new URL(demo.url()).hostname).toBe(hostname);
    await expect(page.getByRole('tab', { name: 'Диалог', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByRole('button', { name: 'Выйти', exact: true }).click();

    await page.getByRole('button', { name: 'Создать Двойника', exact: true }).click();
    await page.getByLabel('Как тебя зовут?').fill('Проверка');
    await page.getByLabel('Электронная почта').fill(`phone-${Date.now()}@example.test`);
    await page.getByLabel('Пароль', { exact: true }).fill('Twin-Phone-Network-Test-2026');
    const registrationReply = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/register');
    await page.getByRole('button', { name: 'Создать Двойника', exact: true }).click();
    const registration = await registrationReply;
    expect(registration.ok()).toBe(true);
    createdTokens.push((await registration.json()).token);
    expect(new URL(registration.url()).hostname).toBe(hostname);
    await expect(page.getByRole('radio').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    for (const token of createdTokens) {
      await request.delete(`${api}/account`, { headers: { Authorization: `Bearer ${token}` }, data: { confirmation: 'DELETE' } });
    }
  }
});

test('phone connection failure can be repaired before signing in', async ({ page, request }) => {
  const origin = process.env.TWIN_LAN_ORIGIN;
  test.skip(!origin, 'Set TWIN_LAN_ORIGIN to the running Expo web address on your Wi-Fi network.');
  const api = `http://${new URL(origin!).hostname}:4318/api`;
  const missingApi = `http://${new URL(origin!).hostname}:4319/api`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript((address) => {
    if (!localStorage.getItem('phone-test-initialized')) {
      localStorage.setItem('twin.server', address);
      localStorage.setItem('phone-test-initialized', 'true');
    }
  }, missingApi);
  await page.route(`${missingApi}/**`, route => route.abort('connectionrefused'));
  let token: string | undefined;
  try {
    await page.goto(origin!);
    await page.getByRole('button', { name: 'Посмотреть демо', exact: true }).click();
    const address = page.getByLabel('Адрес сервера', { exact: true });
    await expect(address).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Нет связи с сервером.' }).first()).toBeVisible();
    await address.fill(api);
    const healthReply = page.waitForResponse(response => response.url() === `${api}/health`);
    await page.getByRole('button', { name: 'Проверить подключение', exact: true }).click();
    const health = await healthReply;
    expect(health.ok()).toBe(true);
    expect(health.request().headers().authorization).toBeUndefined();
    await expect(page.getByRole('alert').filter({ hasText: 'Сервер доступен' }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Сохранить адрес', exact: true }).click();
    await expect(address).toHaveCount(0);
    await page.reload();
    const demoReply = page.waitForResponse(response => response.url() === `${api}/auth/demo`);
    await page.getByRole('button', { name: 'Посмотреть демо', exact: true }).click();
    const demo = await demoReply;
    expect(demo.ok()).toBe(true);
    token = (await demo.json()).token;
    await expect(page.getByRole('tab', { name: 'Диалог', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    if (token) await request.delete(`${api}/account`, { headers: { Authorization: `Bearer ${token}` }, data: { confirmation: 'DELETE' } });
  }
});
