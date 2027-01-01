// Captures dark/light screenshots at 1280 and 420 widths into `target/shots/`.
// Driven by `node scripts/shots.mjs` via `xvfb-run ... nsh test --target linux`.

import { describe, open, test } from "nsh/test";

import { SHOTS_DIR } from "./out.generated";

const SHOWCASE = "showcase.fixture.tsx";
const COMPOSER = "../../src/composer/composer.fixture.tsx";
const TASKBOARD = "../../src/taskboard/taskboard.fixture.tsx";

const VIEWPORTS = [
  { label: "1280", width: 1280, height: 800 },
  { label: "420", width: 420, height: 820 },
] as const;

const SCHEMES = ["dark", "light"] as const;

async function captureMatrix(
  name: string,
  entry: string,
  options: {
    readonly storage?: Record<string, string>;
    readonly ready?: string;
    readonly prepare?: (app: Awaited<ReturnType<typeof open>>, viewport: "1280" | "420") => Promise<void>;
  } = {},
) {
  for (const vp of VIEWPORTS) {
    const app = await open(entry, {
      width: vp.width,
      height: vp.height,
      colorScheme: "dark",
      storage: options.storage ?? null,
    });
    try {
      if (options.ready) await app.waitFor(options.ready, { timeout: 10_000 });
      if (options.prepare) await options.prepare(app, vp.label);
      for (const scheme of SCHEMES) {
        await app.setColorScheme(scheme);
        await app.screenshot(`${SHOTS_DIR}/${name}-${vp.label}-${scheme}.png`);
      }
    } finally {
      app.dispose();
    }
  }
}

describe("visual shots", () => {
  test("shell", async () => {
    await captureMatrix("shell", SHOWCASE, {
      storage: { "shots.scene": "shell" },
      ready: "id:scene-shell",
    });
  }, 60_000);

  test("stream", async () => {
    await captureMatrix("stream", SHOWCASE, {
      storage: { "shots.scene": "stream" },
      ready: "id:scene-stream",
    });
  }, 60_000);

  test("composer", async () => {
    await captureMatrix("composer", COMPOSER, {
      ready: "Gemini Pro",
    });
  }, 60_000);

  test("approvals-perm", async () => {
    await captureMatrix("approvals-perm", SHOWCASE, {
      storage: { "shots.scene": "approvals-perm" },
      ready: "Bash",
    });
  }, 60_000);

  test("approvals-plan", async () => {
    await captureMatrix("approvals-plan", SHOWCASE, {
      storage: { "shots.scene": "approvals-plan" },
      ready: "Visual polish implementation plan",
    });
  }, 60_000);

  test("approvals-question", async () => {
    await captureMatrix("approvals-question", SHOWCASE, {
      storage: { "shots.scene": "approvals-question" },
      ready: "Clarify visual direction",
    });
  }, 60_000);

  test("diff", async () => {
    await captureMatrix("diff", SHOWCASE, {
      storage: { "shots.scene": "diff" },
      ready: "Send 1 review comment",
    });
  }, 60_000);

  test("files", async () => {
    await captureMatrix("files", SHOWCASE, {
      storage: { "shots.scene": "files" },
      ready: "22 lines",
    });
  }, 60_000);

  test("taskboard", async () => {
    await captureMatrix("taskboard", TASKBOARD, {
      ready: "Task overview",
    });
  }, 60_000);

  test("settings", async () => {
    await captureMatrix("settings", SHOWCASE, {
      storage: { "shots.scene": "settings" },
      ready: "Default send behavior",
    });
  }, 60_000);

  test("settings-appearance", async () => {
    await captureMatrix("settings-appearance", SHOWCASE, {
      storage: { "shots.scene": "settings-appearance" },
      ready: "id:scene-settings-appearance",
    });
  }, 60_000);

  test("settings-host", async () => {
    await captureMatrix("settings-host", SHOWCASE, {
      storage: { "shots.scene": "shell" },
      ready: "id:scene-shell",
      async prepare(app) {
        await app.keyboard.press("mod+,");
        await app.waitFor("Overview");
        await app.press("Overview");
        await app.waitFor("Restart daemon");
      },
    });
  }, 60_000);

  test("blur-middle", async () => {
    await captureMatrix("blur-middle", SHOWCASE, {
      storage: { "shots.scene": "blur" },
      ready: "id:agent-timeline",
      async prepare(app) {
        await app.scroll("id:agent-timeline", 320);
      },
    });
  }, 60_000);

  test("overlays-dialog", async () => {
    await captureMatrix("overlays-dialog", SHOWCASE, {
      storage: { "shots.scene": "overlays-dialog" },
      ready: "Add Host",
    });
  }, 60_000);

  test("overlays-menu", async () => {
    await captureMatrix("overlays-menu", SHOWCASE, {
      storage: { "shots.scene": "shell" },
      ready: "id:scene-shell",
      async prepare(app, viewport) {
        if (viewport === "1280") {
          await app.press("label:New tab");
          await app.waitFor("New terminal", { timeout: 5_000 });
        } else {
          await app.press("label:More");
          await app.waitFor("Schedules", { timeout: 5_000 });
        }
      },
    });
  }, 60_000);

  test("empty-nohost", async () => {
    await captureMatrix("empty-nohost", SHOWCASE, {
      storage: { "shots.scene": "empty-nohost" },
      ready: "Welcome to Ait",
    });
  }, 60_000);

  test("empty-draft", async () => {
    await captureMatrix("empty-draft", SHOWCASE, {
      storage: { "shots.scene": "empty-draft" },
      ready: "id:scene-empty-draft",
    });
  }, 60_000);

  test("empty-stream", async () => {
    await captureMatrix("empty-stream", SHOWCASE, {
      storage: { "shots.scene": "empty-stream" },
      ready: "id:scene-empty-stream",
    });
  }, 60_000);
});
