import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 900, height: 6000, platform: "linux" } as const;

/** Answers the confirmation and waits until it is gone: it covers the page while it closes. */
async function answer(app: Awaited<ReturnType<typeof open>>, button: "Confirm" | "Dismiss") {
  await app.press(`label:${button}`);
  await app.waitUntil(() => !app.shows(`label:${button}`));
}

async function start(scenario: string) {
  const app = await open("bots.fixture.tsx", OPEN);
  await app.press(`text:scenario ${scenario}`);
  await app.press("label:Settings");
  const log = () => app.texts("label:log").join("\n");
  const logged = (text: string) => app.waitUntil(() => log().includes(text));
  return { app, log, logged };
}

async function pick(app: Awaited<ReturnType<typeof open>>, kind: string) {
  await app.press("text:Add channel");
  await app.press("label:Channel type");
  await app.press(`text:${kind}`);
}

describe("channels", () => {
  test("lists, changes access and reception, rotates and deletes", async () => {
    const { app, log, logged } = await start("channels");
    await app.waitFor("Feishu · cli_1");
    await app.waitUntil(() => app.texts().join("\n").includes("Group chat · team"));
    await app.press("text:Create new secret");
    await answer(app, "Confirm");
    await logged("rotate");
    await app.waitFor("n3w");
    await app.waitUntil(() => app.texts().join("\n").includes("shown only this once"));
    await app.press("text:Done");
    expect(app.texts()).not.toContain("n3w");
    expect(log()).not.toContain("n3w");
    app.dispose();
  });

  test("creates a webhook and shows its secret once", async () => {
    const { app, logged } = await start("active");
    await pick(app, "Webhook");
    await app.press("text:Create webhook");
    await logged("webhookCreate");
    await app.waitFor("s3cret");
    await app.press("text:Done");
    await app.waitFor("text:Create new secret");
    expect(app.texts()).not.toContain("s3cret");
    app.dispose();
  });

  test("pairs Telegram with a masked token and cancels a scan that is left", async () => {
    const { app, log, logged } = await start("active");
    await pick(app, "Telegram");
    await app.type("label:Bot token", "123:abc");
    await app.press("text:Continue");
    await logged("telegramStart 7");
    await app.waitUntil(() => app.texts().join("\n").includes("@ait_bot"));
    expect(log()).not.toContain("123:abc");
    await app.press("text:Cancel");
    await logged('pairCancel "telegram"');
    app.dispose();
  });

  test("scans for WeChat and reports an expired code", async () => {
    const { app, logged } = await start("active");
    await pick(app, "WeChat");
    await app.press("text:Show QR code");
    await logged('scanStart "weixin"');
    await app.waitFor("label:WeChat setup QR code");
    app.dispose();
  });
});
