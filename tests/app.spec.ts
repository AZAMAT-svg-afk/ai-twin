import { expect, test } from "@playwright/test";

test.afterEach(async ({ page, request }) => {
  // Tear down only the account created inside this isolated browser context.
  const token = await page
    .evaluate(() => sessionStorage.getItem("twin.session"))
    .catch(() => null);
  if (!token) return;
  const state = await request.get("http://localhost:4318/api/state", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (state.ok()) {
    const data = await state.json();
    if (data.profile.demo || data.profile.name === "Проверка") {
      await request.delete("http://localhost:4318/api/account", {
        headers: { Authorization: `Bearer ${token}` },
        data: { confirmation: "DELETE" },
      });
    }
  }
});

test("real account completes learning, prediction, correction, export and erasure", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page
    .getByRole("button", { name: "Создать Двойника", exact: true })
    .click();
  await page.getByLabel("Как тебя зовут?").fill("Проверка");
  await page
    .getByLabel("Электронная почта")
    .fill(`twin-e2e-${Date.now()}@example.test`);
  await page
    .getByLabel("Пароль", { exact: true })
    .fill("Test-Twin-Password-2026");
  await page
    .getByRole("button", { name: "Создать Двойника", exact: true })
    .click();
  for (let i = 0; i < 3; i++) {
    await page.getByRole("radio").first().click();
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/api/answers") && r.status() === 200,
    );
    await page.getByRole("button", { name: "Продолжить", exact: true }).click();
    await response;
  }
  await page.getByRole("button", { name: "Встретить Двойника" }).click();
  await expect(
    page.getByText("С возвращением, Проверка", { exact: false }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Память", exact: true }).click();
  await page
    .getByRole("button", { name: "Рассказать о себе", exact: true })
    .first()
    .click();
  await page
    .getByLabel("Что я помню", { exact: true })
    .fill("Я предпочитаю кофе.");
  await page.getByRole("button", { name: "Вкусы", exact: true }).last().click();
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(
    page.getByText("Я предпочитаю кофе.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Прогноз", exact: true }).click();
  await page.getByLabel("Представь ситуацию").fill("Какой напиток я выберу?");
  await page.getByLabel("Первый вариант").fill("Кофе");
  await page.getByLabel("Второй вариант").fill("Чай");
  await page.getByRole("button", { name: "Узнать мой прогноз" }).click();
  await expect(page.getByText("МОЙ ПРОГНОЗ", { exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "Чай", exact: true }).click();
  await page
    .getByLabel("Что повлияло на решение?")
    .fill("Сегодня хочу чай, потому что вечером избегаю кофеина.");
  await page.getByRole("button", { name: "Сравнить ответы" }).click();
  await expect(
    page.getByText("Я ошибся. И это полезно.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Зеркало", exact: true }).click();
  await expect(page.getByText("1 проверено", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Память", exact: true }).click();
  await page.getByText("Я предпочитаю кофе.", { exact: true }).click();
  await page.getByRole("button", { name: "Изменить", exact: true }).click();
  await page
    .getByLabel("Что я помню", { exact: true })
    .fill("Я предпочитаю чай.");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(
    page.getByText("Я предпочитаю чай.", { exact: true }).last(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Забыть", exact: true }).click();
  await expect(
    page.getByText("Я предпочитаю чай.", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("button", { name: "Приватность", exact: true }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Экспортировать мои данные" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/twin-export.*json/);
  await page
    .getByRole("button", { name: "Удалить аккаунт и данные", exact: true })
    .click();
  await page.getByRole("button", { name: "Удалить безвозвратно" }).click();
  await expect(
    page.getByRole("button", { name: "Создать Двойника", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("explicit demo is responsive, keyboard accessible and persists language", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto("/");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.screenshot({
    path: "docs/screenshots/welcome-desktop.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Посмотреть демо" }).click();
  await expect(page.getByText("ДЕМО-ПРОФИЛЬ", { exact: true })).toBeVisible();
  await page.screenshot({
    path: "docs/screenshots/home-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("tab", { name: "Двойник", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "docs/screenshots/home-mobile.png",
    fullPage: true,
  });
  await page.getByRole("tab", { name: "Диалог", exact: true }).click();
  await page.getByLabel("Что у тебя на уме?").fill("Что для меня важно?");
  const reply = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/chat" && response.request().method() === "POST",
    { timeout: 240_000 },
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  expect((await reply).ok()).toBe(true);
  await expect(
    page.getByText("Сохранить мысль в память", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Настройки", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "English", exact: true }).click();
  await expect(
    page.getByText("Your personal space.", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(
    page.getByRole("tab", { name: "Talk", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Create my Twin", exact: true }),
  ).toBeVisible();
});

test("late replies preserve a new draft and cannot restore a signed-out account", async ({
  page,
}) => {
  test.setTimeout(510_000);
  await page.goto("/");
  await page.getByRole("button", { name: "Посмотреть демо" }).click();
  await page.getByRole("tab", { name: "Диалог", exact: true }).click();
  let release!: () => void, entered!: () => void;
  let wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  await page.route("**/api/chat", async (route) => {
    const response = await route.fetch({ timeout: 240_000 });
    entered();
    await wait;
    await route.fulfill({ response });
  });
  const draft = page.getByLabel("Что у тебя на уме?");
  await draft.fill("Что для меня важно?");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await started;
  await draft.fill("Новая мысль, которую я ещё не отправил");
  release();
  await expect(
    page.getByRole("button", { name: "Отправить", exact: true }),
  ).toBeEnabled();
  await expect(draft).toHaveValue("Новая мысль, которую я ещё не отправил");
  wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await started;
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Создать Двойника", exact: true }),
  ).toBeVisible();
  const finished = page.waitForResponse((r) => r.url().endsWith("/api/chat"));
  release();
  await finished;
  await expect(
    page.getByRole("button", { name: "Создать Двойника", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => sessionStorage.getItem("twin.session")),
  ).toBe(null);
});

test("opted-in offline memory remains readable and reconnect restores writes", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Посмотреть демо" }).click();
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("button", { name: "Приватность", exact: true }).click();
  await page
    .getByRole("switch", { name: "Хранить копию на устройстве" })
    .check();
  await page.keyboard.press("Escape");
  await expect
    .poll(async () =>
      page.evaluate(() => !!localStorage.getItem("twin.snapshot")),
    )
    .toBe(true);
  await page.route("**/api/state", (route) => route.abort("failed"));
  await page.reload();
  await expect(
    page.getByText("Без сети · сохранённая копия · Попробовать снова", {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Память", exact: true }).click();
  await expect(
    page.getByText("То, что я помню.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Рассказать о себе", exact: true })
    .first()
    .click();
  await page
    .getByLabel("Что я помню", { exact: true })
    .fill("Не должно сохраниться без сети");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(
    page.getByText("Для сохранения изменений нужно подключение к серверу.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.unroute("**/api/state");
  await page
    .getByRole("button", {
      name: "Без сети · сохранённая копия · Попробовать снова",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("Без сети · сохранённая копия · Попробовать снова", {
      exact: true,
    }),
  ).toHaveCount(0);
});
