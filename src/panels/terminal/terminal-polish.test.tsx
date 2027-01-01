import { describe, expect, open, test } from "nsh/test";

import { createTerminalRenamePort } from "../../runtime/terminal-rename";
import { resolveTerminalKeyCommand, TERMINAL_KEY_BAR_ITEMS } from "./logic";

const OPEN = { width: 420, height: 700, platform: "linux" } as const;

describe("terminal key bar and rename helpers", () => {
  test("includes required mobile shortcut keys and resolves Ctrl combinations", () => {
    const texts = TERMINAL_KEY_BAR_ITEMS.map((i) => i.text);
    for (const expected of ["Esc", "Tab", "↑", "↓", "←", "→", "/", "-", "|", "~", "^C", "↵"]) {
      expect(texts).toContain(expected);
    }
    expect(resolveTerminalKeyCommand("escape", false)).toBe("escape");
    expect(resolveTerminalKeyCommand("left", true)).toBe("ctrl+left");
    expect(resolveTerminalKeyCommand("/", true)).toBe("ctrl+/");
    expect(resolveTerminalKeyCommand("ctrl+c", true)).toBe("ctrl+c");
    expect(resolveTerminalKeyCommand("-", true)).toBe("-");
  });

  test("rename port sends terminal.rename.request and surfaces rejection", async () => {
    const calls: { serverId: string; method: string; params: unknown }[] = [];
    let ok = true;
    const port = createTerminalRenamePort({
      host: (serverId: string) => ({
        request: async (method: string, params: unknown) => {
          calls.push({ serverId, method, params });
          return ok ? { success: true, error: null } : { success: false, error: "locked" };
        },
      }),
    } as never);

    await port.rename("s1", "s1/term-42", "Build server");
    expect(calls[0]).toEqual({
      serverId: "s1",
      method: "terminal.rename.request",
      params: { terminalId: "term-42", title: "Build server" },
    });

    ok = false;
    await expect(port.rename("s1", "s1/term-42", "Nope")).rejects.toThrow("locked");
  });
});

describe("KeyBar and RenameTerminalDialog views", () => {
  test("sends special keys and Ctrl combinations, then renames terminal with error handling", async () => {
    const app = await open("./terminal-polish.fixture.tsx", OPEN);
    await app.waitFor("label:Escape");
    await app.press("label:Escape");
    await app.press("label:Tab key");
    await app.press("label:Slash");
    await app.press("label:Hyphen");
    await app.press("label:Control modifier");
    await app.press("label:Left arrow");
    await app.waitUntil(() =>
      app.texts().join("\n").includes("sent:escape,tab,/,-,ctrl+left"),
    );

    // Rename failure surfaces error
    await app.press("toggle-fail");
    await app.press("open-rename");
    await app.waitFor("Rename terminal");
    await app.clear("label:Terminal name");
    await app.type("label:Terminal name", "Dev shell");
    await app.press("Rename");
    await app.waitFor("Rename denied");

    // Close dialog, disable simulated failure, reopen and succeed
    await app.press("Cancel");
    await app.waitUntil(() => !app.shows("Rename terminal"));
    await app.press("toggle-fail");
    await app.press("open-rename");
    await app.waitFor("Rename terminal");
    await app.clear("label:Terminal name");
    await app.type("label:Terminal name", "Dev shell");
    await app.press("Rename");
    await app.waitFor("text:title:Dev shell");
    app.dispose();
  });
});
