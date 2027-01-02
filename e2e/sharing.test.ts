// Run by `node scripts/e2e.mjs sharing`: a real `aitd` enrolled in a local account center,
// publishing real shares accepted by a second account, exercising collaborator, viewer, custom
// ("own agents only") permissions, and immediate revocation end to end.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-sharing.generated";

describe("guest sharing against a real daemon", () => {
  test(
    "collaborator replies, viewer cannot, custom own-agents blocks files/git/terminal, and revocation cuts access",
    async () => {
      const { center } = env as { center: string };
      const ask = (request: string) => console.log(`@@${request}`);
      const app = await open("../App.tsx", { width: 1360, height: 900, platform: "linux" });
      const slow = { timeout: 30_000 };
      const shown = () => app.texts().join("\n");
      const shows = (text: string) => shown().includes(text);
      const step = async (name: string, run: () => Promise<void>) => {
        try {
          await run();
          console.log(`step ok: ${name}`);
        } catch (error) {
          console.log(`step FAILED: ${name}\n${JSON.stringify(app.texts())}`);
          throw error;
        }
      };

      const authorizations = () => app.openedUrls().filter((url) => url.includes("/v1/auth/authorize"));
      const openSettings = async () => {
        await app.press("text:Guest E2E >> nth=0");
        await app.waitFor("text:Settings", slow);
        await app.press("text:Settings");
      };

      await step("sign in as the guest account on the local center", async () => {
        await app.waitFor("Welcome to Ait", slow);
        await app.press("Direct connection");
        await app.press("text:Online Service >> nth=0");
        await app.waitFor("Sign in / Register", slow);
        await app.press("label:Service entry");
        await app.waitFor("Custom URL", slow);
        await app.press("Custom URL");
        await app.type("id:account-center", center);
        await app.press("Save");
        const before = authorizations().length;
        await app.press("Sign in / Register");
        await app.waitUntil(() => authorizations().length > before, slow);
        ask(`browser ${authorizations()[before]!}`);
        // The single-agent share puts the shared host in the shell once identified.
        await app.waitFor("text:Guest E2E >> nth=0", slow);
      });

      await step("single-agent collaborator can view history and reply", async () => {
        await openSettings();
        await app.waitFor("Shared", slow);
        await app.press("Shared");
        await app.waitFor("Owner box", slow);
        await app.waitFor("Collaborator", slow);
        await app.press("label:Open Owner session");
        await app.waitUntil(() => shows("owner hello") && shows("Claude: owner hello"), slow);
        await app.waitFor("label:Message", slow);
        await app.type("label:Message", "agent collaborator reply");
        await app.waitUntil(() => app.enabled("text:Send"), slow);
        await app.press("text:Send");
        await app.waitUntil(() => shows("Claude: agent collaborator reply"), slow);
      });

      await step("single-agent viewer is read-only and cannot reply", async () => {
        ask("agent-viewer");
        // Go back to SharedWithMePage and wait for the live reconnected "Viewer" role badge.
        await app.press("text:Back >> nth=1");
        await app.waitFor("Viewer", slow);
        await app.press("label:Open Owner session");
        await app.waitUntil(() => shows("Read-only") && !shows("This Host is unavailable."), slow);
        expect(app.shows("label:Message")).toBe(false);
        expect(app.shows("text:Send")).toBe(false);
      });

      await step("workspace collaborator can create an agent, reply, and use files/git/terminal", async () => {
        await app.press("label:Back");
        ask("workspace-collaborator");
        await app.waitFor("Seeded space", slow);
        await app.press("Seeded space");
        await app.waitFor("label:New tab", slow);
        await app.press("label:New tab");
        await app.waitFor("text:Agent", slow);
        await app.press("text:Agent");
        await app.waitFor("label:Message", slow);
        await app.type("label:Message", "workspace collaborator hello");
        await app.waitUntil(() => app.enabled("label:Send"), slow);
        await app.press("label:Send");
        await app.waitUntil(() => shows("Claude: workspace collaborator hello"), slow);
        await app.waitUntil(() => !app.shows("label:Stop turn"), slow);

        // Files: collaborator sees create controls and editable file.
        await app.press("label:Toggle explorer");
        await app.waitFor("Files", slow);
        await app.press("Files");
        await app.waitFor("hello.txt", slow);
        await app.waitFor("label:New file", slow);
        await app.press("hello.txt");
        await app.waitUntil(() => shows("hello from the real daemon"), slow);
        expect(app.shows("label:Save")).toBe(true);
        expect(shows("Read-only")).toBe(false);

        // Changes: collaborator sees Git actions.
        await app.press("Changes");
        await app.waitFor("label:Git actions", slow);

        // Terminal: collaborator can create and interact.
        await app.keyboard.press("mod+shift+t");
        await app.waitFor("label:New terminal", slow);
        expect(shows("Read-only")).toBe(false);
      });

      await step("workspace viewer cannot reply or write files/git/terminal", async () => {
        ask("workspace-viewer");
        // Wait for the workspace rename delivered only over the live reconnected viewer session.
        await app.waitFor("Seeded space (viewer)", slow);
        // Terminal becomes read-only with no creation control.
        await app.waitUntil(() => !app.shows("label:New terminal") && shows("Read-only"), slow);
        // Changes hides Git write actions.
        expect(app.shows("label:Git actions")).toBe(false);
        // Files hides creation controls.
        await app.press("Files");
        await app.waitFor("hello.txt", slow);
        expect(app.shows("label:New file")).toBe(false);
        expect(app.shows("label:New folder")).toBe(false);
        // Editor tab is read-only (no Save button).
        expect(app.shows("label:Save")).toBe(false);
        // Composer on the agent cannot send.
        await app.press("text:workspace collaborator hello >> nth=0");
        await app.waitFor("label:Message", slow);
        expect(app.enabled("label:Send")).toBe(false);
      });

      await step("custom own-agents grant can reply to own agent, cannot write files/git/terminal", async () => {
        ask("workspace-custom");
        // Wait for the rename delivered over the live reconnected custom session.
        await app.waitFor("Seeded space (custom)", slow);
        await app.type("label:Message", "custom own agent reply");
        await app.waitUntil(() => app.enabled("label:Send"), slow);
        await app.press("label:Send");
        await app.waitUntil(() => shows("Claude: custom own agent reply"), slow);
        await app.waitUntil(() => !app.shows("label:Stop turn"), slow);

        // Owner's session is hidden by aitd's `agents: "own"` filter.
        expect(shows("Owner session")).toBe(false);

        // Terminal stays read-only with no creation control.
        await app.press("Terminal");
        await app.waitFor("Read-only", slow);
        expect(app.shows("label:New terminal")).toBe(false);

        // Files stays read-only: no New file / New folder, and opened file has no Save.
        await app.press("Files");
        await app.waitFor("hello.txt", slow);
        expect(app.shows("label:New file")).toBe(false);
        expect(app.shows("label:New folder")).toBe(false);
        await app.press("text:hello.txt >> nth=0");
        await app.waitUntil(() => shows("hello from the real daemon"), slow);
        expect(app.shows("label:Save")).toBe(false);
        expect(shows("Read-only")).toBe(true);

        // Changes hides all Git write menus.
        await app.press("Changes");
        await app.waitFor("label:Reload changes", slow);
        expect(app.shows("label:Git actions")).toBe(false);
        expect(app.shows("label:Base branch")).toBe(false);
      });

      await step("revoking the share immediately removes access", async () => {
        ask("revoke");
        await app.waitFor("You're signed in", slow);
        expect(shows("Seeded space")).toBe(false);
      });
    },
    300_000,
  );
});
