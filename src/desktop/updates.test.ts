import { describe, expect, test } from "nsh/test";

import { checkClientUpdate } from "@/settings/app-prefs";

import { hasConfiguredUpdater } from "./updates";

describe("desktop updates", () => {
  test("reports unconfigured when nsh.json declares no updater source", async () => {
    expect(hasConfiguredUpdater(() => ({ version: null }))).toBe(false);
    expect(hasConfiguredUpdater(() => ({ version: "0.1.0" }))).toBe(true);

    const result = await checkClientUpdate("stable", { shellInfo: () => ({ version: null }) });
    expect(result.status).toBe("unconfigured");
    expect(result.message).toContain("No update source");
  });
});
