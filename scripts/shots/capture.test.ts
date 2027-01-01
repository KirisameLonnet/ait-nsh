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
const STEP3_DESKTOP = [{ label: "1440", width: 1440, height: 900 }] as const;
const STEP3_NARROW = [{ label: "900", width: 900, height: 700 }] as const;
type CaptureViewport = { readonly label: string; readonly width: number; readonly height: number };

const SCHEMES = ["dark", "light"] as const;

async function captureMatrix(
  name: string,
  entry: string,
  options: {
    readonly storage?: Record<string, string>;
    readonly ready?: string;
    readonly prepare?: (app: Awaited<ReturnType<typeof open>>, viewport: string) => Promise<void>;
    readonly prepareAfterScheme?: (app: Awaited<ReturnType<typeof open>>) => Promise<void>;
    readonly viewports?: readonly CaptureViewport[];
    readonly schemes?: readonly (typeof SCHEMES)[number][];
    readonly fileName?: (viewport: string, scheme: (typeof SCHEMES)[number]) => string;
  } = {},
) {
  for (const vp of options.viewports ?? VIEWPORTS) {
    const app = await open(entry, {
      width: vp.width,
      height: vp.height,
      colorScheme: "dark",
      storage: options.storage ?? null,
    });
    try {
      const waitForReady = async (selector = options.ready) => {
        if (selector) await app.waitFor(selector, { timeout: 10_000 });
      };
      await waitForReady();
      if (options.prepare) await options.prepare(app, vp.label);
      for (const scheme of options.schemes ?? SCHEMES) {
        await app.setColorScheme(scheme);
        if (options.prepareAfterScheme) {
          await options.prepareAfterScheme(app);
          await waitForReady();
        }
        await app.screenshot(`${SHOTS_DIR}/${options.fileName?.(vp.label, scheme) ?? `${name}-${vp.label}-${scheme}.png`}`);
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

  test("step3 desktop audit", async () => {
    const shell = { storage: { "shots.scene": "shell" }, ready: "id:scene-shell", viewports: STEP3_DESKTOP } as const;
    const save = (file: string) => (_viewport: string, scheme: (typeof SCHEMES)[number]) => `step3-${file}-${scheme}.png`;
    const shot = async (
      file: string,
      prepare?: (app: Awaited<ReturnType<typeof open>>) => Promise<void>,
    ) =>
      captureMatrix(`step3/${file}`, SHOWCASE, {
        storage: { "shots.scene": "shell" },
        ready: "id:scene-shell",
        prepare: prepare ? (app) => prepare(app) : undefined,
        viewports: STEP3_DESKTOP,
        fileName: save(file),
      });

    await shot("new-session", async (app) => {
      await app.press("label:New tab");
      await app.press("New agent");
    });
    await shot("chat-middle", async (app) => app.scroll("id:agent-timeline", 320));
    await shot("chat-files");
    await shot("new-tab-menu", async (app) => app.press("label:New tab"));
    await shot("tab-menu", async (app) => app.rightClick("UI Foundation Bootstrap"));
    await shot("host-menu", async (app) => app.press("label:Hosts"));
    await shot("workspace-context", async (app) => app.rightClick("NSH UI Foundation >> nth=0"));
    await shot("workspace-menu", async (app) => app.press("label:Workspace actions"));
    await shot("account-menu", async (app) => app.press("Demo User"));
    await shot("history", async (app) => app.press("History"));
    await shot("search", async (app) => app.keyboard.press("mod+k"));
    await shot("schedules", async (app) => app.press("Schedules"));
    await shot("bots", async (app) => app.press("Bots"));
    await shot("task-board", async (app) => app.press("Task Board"));
    await shot("terminal", async (app) => {
      await app.press("label:New tab");
      await app.press("New terminal");
    });
    await shot("settings-general", async (app) => app.keyboard.press("mod+,"));
    await shot("settings-appearance", async (app) => {
      await app.keyboard.press("mod+,");
      await app.press("Appearance");
    });
    await shot("settings-providers", async (app) => {
      await app.keyboard.press("mod+,");
      await app.press("Providers");
    });
    await shot("settings-host", async (app) => {
      await app.press("label:Hosts");
      await app.press("Local Workstation · 0.12.0");
    });
    await shot("confirmation", async (app) => {
      await app.rightClick("NSH UI Foundation >> nth=0");
      await app.press("Archive…");
    });
    await shot("form-overlay", async (app) => {
      await app.press("label:Hosts");
      await app.press("Add host…");
    });
    await shot("ghostty-menu", async (app) => {
      await app.keyboard.press("mod+,");
      await app.press("Appearance");
      await app.press("Ghostty");
      await app.keyboard.press("escape");
      await app.press("label:New tab");
    });
  }, 600_000);

  test("step3 narrow audit", async () => {
    const capture = (name: string, prepare?: (app: Awaited<ReturnType<typeof open>>) => Promise<void>) =>
      captureMatrix(`step3/narrow-${name}`, SHOWCASE, {
        storage: { "shots.scene": name === "split" ? "split" : "shell" },
        ready: `id:scene-${name === "split" ? "split" : "shell"}`,
        prepare: prepare ? (app) => prepare(app) : undefined,
        viewports: STEP3_NARROW,
        fileName: (_viewport, scheme) => `step3-narrow-${name}-${scheme}.png`,
      });
    await capture("chat", async (app) => app.scroll("id:agent-timeline", 320));
    await capture("settings", async (app) => app.keyboard.press("mod+,"));
    await capture("split");
  }, 180_000);

  test("step3 host dropdown", async () => {
    await captureMatrix("step3/host-menu", SHOWCASE, {
      storage: { "shots.scene": "shell" },
      ready: "id:scene-shell",
      viewports: STEP3_DESKTOP,
      prepareAfterScheme: async (app) => app.press("label:Hosts"),
      fileName: (_viewport, scheme) => `step3-host-menu-${scheme}.png`,
    });
  }, 60_000);
});
