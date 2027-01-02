// Temporary screenshot capture test (deleted after inspecting screenshots).

import { describe, open, test } from "nsh/test";

import { SHOTS_DIR } from "../../../scripts/shots/out.generated";

const ENTRY = "zz-shots.fixture.tsx";
const SCHEMES = ["dark", "light"] as const;

describe("chat outline visual shots", () => {
  test("200 messages resting, hover-mid, and hover-top in dark and light", async () => {
    const app = await open(ENTRY, {
      width: 1280,
      height: 800,
      colorScheme: "dark",
      storage: null,
    });
    try {
      await app.waitFor("id:chat-outline-rail", { timeout: 10_000 });
      await app.waitFor("id:chat-outline-tick-1", { timeout: 10_000 });
      await app.waitFor("id:chat-outline-tick-399", { timeout: 10_000 });

      for (const scheme of SCHEMES) {
        await app.setColorScheme(scheme);

        // 1. Resting state (move pointer away from rail so no preview is open).
        await app.hover("id:agent-timeline");
        await app.waitUntil(() => !app.shows("id:chat-outline-preview"), { timeout: 5_000 });
        await app.screenshot(`${SHOTS_DIR}/outline-resting-${scheme}.png`);

        // 2. Hover middle tick (#100, seq 199).
        await app.hover("id:chat-outline-tick-199");
        await app.waitFor("id:chat-outline-preview", { timeout: 5_000 });
        await app.waitUntil(() => (app.layout("id:chat-outline-pill-199")?.width ?? 0) >= 24, {
          timeout: 5_000,
        });
        await app.screenshot(`${SHOTS_DIR}/outline-hover-mid-${scheme}.png`);

        // 3. Hover topmost tick (#1, seq 1).
        await app.hover("id:chat-outline-tick-1");
        await app.waitUntil(
          () => (app.texts("id:chat-outline-preview")[0] ?? "").includes("Turn 1:"),
          { timeout: 5_000 },
        );
        await app.waitUntil(() => (app.layout("id:chat-outline-pill-1")?.width ?? 0) >= 24, {
          timeout: 5_000,
        });
        await app.screenshot(`${SHOTS_DIR}/outline-hover-top-${scheme}.png`);
      }
    } finally {
      app.dispose();
    }
  }, 60_000);
});
