import { describe, expect, open, test } from "nsh/test";

import { buildConflictPatch, parseMarkdownFrontMatter } from "./FilePreviews";

describe("Editor preview & conflict helpers", () => {
  test("parses YAML frontmatter into key-value rows and strips it from markdown body", () => {
    const parsed = parseMarkdownFrontMatter("---\ntitle: Doc\ntags: [a, b]\n---\n\n# Body");
    expect(parsed.frontMatter).toEqual([
      { key: "title", value: "Doc" },
      { key: "tags", value: "a, b" },
    ]);
    expect(parsed.body).toBe("\n# Body");
  });

  test("builds a valid unified conflict diff patch between disk and local buffers", () => {
    const patch = buildConflictPatch("README.md", "a\ndisk line", "a\nlocal line");
    expect(patch).toContain("diff --git a/README.md b/README.md");
    expect(patch).toContain("-disk line");
    expect(patch).toContain("+local line");
  });
});

describe("FileEditor view", () => {
  test("renders Markdown frontmatter preview, switches Preview/Source, shows conflict with diff/reload confirmation, and never silently overwrites disk", async () => {
    const app = await open("./editor.fixture.tsx", { width: 1000, height: 700, platform: "linux" });

    // Starts in Preview mode with Frontmatter table and Preview/Source segmented toggle.
    await app.waitFor("text:title");
    await app.waitFor("text:Guide");
    await app.waitFor("text:alpha, beta");
    await app.waitFor("text:Preview");
    await app.waitFor("text:Source");
    // No manual Save button, no redundant file path in top bar.
    expect(app.shows("Save")).toBe(false);

    // Switch to Source mode.
    await app.press("text:Source");
    await app.waitFor("README.md");
    await app.waitFor("text:Ln 1, Col 1");

    // Edit locally, then trigger an external disk modification.
    await app.type("README.md", "LOCAL ");
    await app.press("Simulate external edit");

    // Conflict banner appears with View diff, Reload, and Keep mine; disk is untouched.
    await app.waitFor("text:Changed on disk");
    await app.waitFor("text:View diff");
    await app.waitFor("text:Reload");
    await app.waitFor("text:Keep mine");
    expect(app.texts()).toContain("writes:0");
    expect(app.texts()).toContain("disk:Disk external edit.");

    // View diff opens dialog comparing disk (-) and local (+).
    await app.press("text:View diff");
    await app.waitFor("text:Conflict in README.md");
    await app.waitFor("text:Disk external edit.");
    await app.press("text:Close");
    await app.waitUntil(() => !app.texts().includes("Conflict in README.md"));

    // Reload asks for confirmation; Cancel preserves local buffer and conflict banner.
    app.onDialog(() => "Cancel");
    await app.press("text:Reload");
    await app.waitUntil(() => app.dialogs().length === 1);
    expect(app.dialogs()[0]).toMatchObject({ title: "Reload from disk?" });
    expect(app.texts()).toContain("Changed on disk");

    // Keep mine explicitly overwrites disk with local edits and clears conflict.
    await app.press("text:Keep mine");
    await app.waitUntil(() => !app.texts().includes("Changed on disk"));
    expect(app.texts()).toContain("writes:1");
    expect(app.texts()).toContain("disk:Original body line.");

    app.dispose();
  });
});
