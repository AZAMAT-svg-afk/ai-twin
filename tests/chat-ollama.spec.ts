import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const API = "http://127.0.0.1:4318/api";
const REPLY_TIMEOUT = 240_000;

test.describe("live Ollama dialogue", () => {
  test.skip(
    process.env.TWIN_LIVE_CHAT !== "1",
    "Set TWIN_LIVE_CHAT=1 with the API and a real Ollama model running.",
  );
  test.use({ viewport: { width: 390, height: 844 } });

  test("answers without saved memory and keeps the previous answer in context", async ({
    page,
    request,
  }) => {
    test.setTimeout(REPLY_TIMEOUT * 2 + 90_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    const health = await request.get(`${API}/health`);
    expect(health.ok(), await health.text()).toBe(true);
    const healthState = await health.json();
    expect(healthState.ok).toBe(true);
    expect(healthState.ai.engine).toBe("ollama");
    expect(healthState.ai.status).toBe("ready");

    const registration = await request.post(`${API}/auth/register`, {
      data: {
        email: `twin-live-chat-${randomUUID()}@example.test`,
        password: `Twin-live-${randomUUID()}`,
        name: "Проверка",
        locale: "ru",
      },
    });
    expect(registration.ok(), await registration.text()).toBe(true);
    const created = await registration.json();
    const token: string = created.token;
    const owner: string = created.snapshot.profile.id;
    const headers = { Authorization: `Bearer ${token}` };

    try {
      expect(token).toBeTruthy();
      expect(owner).toBeTruthy();
      expect(created.snapshot.memories).toEqual([]);
      expect(created.snapshot.messages).toEqual([]);

      const onboarded = await request.patch(`${API}/profile`, {
        headers,
        data: { onboarded: true },
      });
      expect(onboarded.ok(), await onboarded.text()).toBe(true);

      await page.goto("/");
      await page.addInitScript((session) => {
        sessionStorage.setItem("twin.session", session);
        sessionStorage.setItem("twin.session.server", `${location.protocol}//${location.hostname}:4318/api`);
      }, token);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.reload();
      await page.getByRole("tab", { name: "Диалог", exact: true }).click();
      await expect(
        page.getByText("Ollama подключён", { exact: true }),
      ).toBeVisible();

      const input = page.getByLabel("Что у тебя на уме?", { exact: true });
      const send = page.getByRole("button", { name: "Отправить", exact: true });
      const ask = async (text: string, expectedMessageCount: number) => {
        await input.fill(text);
        const pending = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/api/chat" &&
            response.request().method() === "POST",
          { timeout: REPLY_TIMEOUT },
        );
        await send.click();
        const response = await pending;
        expect(response.ok(), await response.text()).toBe(true);
        const state = await response.json();
        expect(state.profile.id).toBe(owner);
        expect(state.provider).toBe("remote");
        expect(state.ai.engine).toBe("ollama");
        expect(state.ai.status).toBe("ready");
        expect(state.memories).toEqual([]);
        expect(state.messages).toHaveLength(expectedMessageCount);
        const reply = state.messages.at(-1);
        expect(reply.role).toBe("assistant");
        expect(reply.text).toMatch(/\b391\b/u);
        expect(reply.memoryIds).toEqual([]);
        await expect(
          page.getByText(reply.text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"), { exact: true }).last(),
        ).toBeVisible();
        await expect(input).toHaveValue("");
        await expect(
          page.getByText("Ollama подключён", { exact: true }),
        ).toBeVisible();
      };

      await ask("Сколько будет 17 × 23? Ответь кратко.", 2);
      await ask("Какое число ты только что назвал?", 4);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: "docs/screenshots/chat-ollama-mobile.png",
        fullPage: true,
      });
      expect(errors).toEqual([]);
    } finally {
      // This token belongs only to the account created by this test.
      if (token) {
        const removed = await request.delete(`${API}/account`, {
          headers,
          data: { confirmation: "DELETE" },
        });
        expect(removed.ok(), await removed.text()).toBe(true);
      }
    }
  });
});
