/** One person talking to Jassim on the page, and what each of their messages cost. */
import { expect, test as base, type Locator, type Page } from "@playwright/test";

type Turn = { status: number; ms: number; cost?: { calls: number; input: number; cached: number; output: number }; error?: string };

/** Replies that mean something broke, whatever the question was. */
const BROKEN = /تعذر إكمال الرد|انقطع الاتصال|تعذر الاتصال|حدث خطأ/u;
/** Of other sites or the browser, not ours. A photo the storage refuses from the browser goes through our server instead (lib/upload-file.ts). */
const NOT_OURS = /Failed to load resource|ERR_BLOCKED|third-party|net::ERR_ABORTED|Access to fetch at 'https:\/\/[^/']*storageapi\.dev\//i;

export class Jassim {
  readonly turns: Turn[] = [];
  readonly faults: string[] = [];
  constructor(readonly page: Page) {
    page.on("pageerror", (error) => this.faults.push(`page error: ${error.message.slice(0, 200)}`));
    page.on("console", (message) => {
      if (message.type() === "error" && !NOT_OURS.test(message.text())) this.faults.push(`console: ${message.text().slice(0, 200)}`);
    });
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (response.status() >= 500 && url.origin === new URL(page.url() || "about:blank").origin) this.faults.push(`${response.status()} ${url.pathname.replace(/[0-9a-f-]{30,}/g, ":id")}`);
    });
  }

  /** `hurried`: someone who types before the page has finished loading. */
  async open({ hurried = false } = {}) {
    // Reads a copy of each answer's own stream, so the page still receives it word by word.
    await this.page.addInitScript(() => {
      const turns: unknown[] = ((window as any).__turns = []);
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
        const asks = (init?.method ?? "GET").toUpperCase() === "POST" && /^\/api\/ai\/(?:preview|conversations\/[^/]+\/(?:turns|messages)[^/]*)$/.test(url.pathname);
        const started = Date.now();
        const response = await original(input, init);
        if (asks)
          void response
            .clone()
            .text()
            .catch(() => "")
            .then((text) => {
              const events = text.split("\n").filter((line) => line.startsWith("data:")).flatMap((line) => { try { return [JSON.parse(line.slice(5))]; } catch { return []; } });
              const header = response.headers.get("x-jassim-cost");
              const cost = events.find((event) => event.type === "cost") ?? (header ? JSON.parse(header) : undefined);
              turns.push({ status: response.status, ms: Date.now() - started, cost, error: events.find((event) => event.type === "error")?.code });
            });
        return response;
      };
    });
    const ready = ["/api/auth/me", "/api/markets"].map((path) => this.page.waitForResponse((response) => new URL(response.url()).pathname === path, { timeout: 60_000 }));
    await this.page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(this.page.getByTestId("input-ai-composer")).toBeVisible({ timeout: 60_000 });
    if (!hurried) {
      await Promise.all(ready);
      await this.page.waitForTimeout(500);
    } else void Promise.allSettled(ready);
  }

  /** An account's page reopens its last conversation; each journey starts its own. */
  async newConversation() {
    const button = this.page.locator("[data-testid=button-new-conversation-header]:visible, [data-testid=button-new-conversation]:visible").first();
    if (!(await button.isVisible())) await this.page.getByTestId("button-toggle-conversation-history").first().click();
    // The page ignores the button while it is still restoring the last conversation: pressed again, as a person would.
    await expect(async () => {
      const created = this.page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/ai/conversations", { timeout: 8_000 });
      void created.catch(() => undefined);
      await button.click({ timeout: 5_000 });
      await created;
    }).toPass({ timeout: 45_000 });
    await expect(this.page.locator('[data-role="assistant"]')).toHaveCount(0);
    await this.page.waitForTimeout(500);
  }

  get last(): Locator {
    return this.page.locator('[data-role="assistant"]').last();
  }

  /** Sends one message and gives back Jassim's answer once it is complete. */
  async say(text: string): Promise<Locator> {
    await this.page.getByTestId("input-ai-composer").fill(text);
    await expect(this.page.getByTestId("input-ai-composer")).toHaveValue(text);
    return this.answerTo(() => this.page.getByTestId("button-send-ai-message").click());
  }

  async answerTo(act: () => Promise<unknown>): Promise<Locator> {
    const before = this.turns.length;
    await act();
    await this.page.waitForFunction((count) => (window as any).__turns.length > count, before, { timeout: 90_000 });
    this.turns.splice(0, this.turns.length, ...((await this.page.evaluate(() => (window as any).__turns)) as Turn[]));
    const turn = this.turns.at(-1)!;
    expect(turn.status, "the answer's status").toBeLessThan(400);
    expect(turn.error, "the answer's error").toBeUndefined();
    await expect(this.page.getByTestId("button-stop-ai-response")).toHaveCount(0);
    await expect(this.last).toBeVisible();
    await expect(this.last).not.toContainText(BROKEN);
    return this.last;
  }

  /** Nothing is cut off or scrolls sideways at this size. */
  async fits() {
    expect(await this.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), "sideways scroll").toBeLessThanOrEqual(1);
  }
}

export const test = base.extend<{ jassim: Jassim }>({
  jassim: async ({ page }, use, info) => {
    const jassim = new Jassim(page);
    await use(jassim);
    if (info.status !== info.expectedStatus)
      await page.screenshot({ path: `${import.meta.dirname}/pictures/${info.project.name}-${info.line}.png`, mask: [page.getByText(/\+?\d{8,}/), page.locator('a[href^="tel:"], input[type="tel"]')] }).catch(() => undefined);
    info.annotations.push({ type: "cost", description: JSON.stringify(jassim.turns) });
    expect.soft(jassim.faults, `errors on the page: ${[...new Set(jassim.faults)].join(" · ")}`).toEqual([]);
  },
});
export { expect };
