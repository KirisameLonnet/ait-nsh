import { describe, expect, open, test } from "nsh/test";

const desktop = { width: 900, height: 640, platform: "linux" as const };
const log = (app: Awaited<ReturnType<typeof open>>) => app.texts("id:log").join("");

describe("composer dock", () => {
  test("stays quiet: collapsed pills, short model name, mode label on wide desktop", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    const texts = app.texts();
    expect(texts).toContain("1 needs input");
    expect(texts).toContain("2 queued");
    expect(texts).toContain("Gemini Pro");
    expect(texts).toContain("Accept Edits");
  });

  test("the context ring in the footer opens the details with the export", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    expect(app.texts()).not.toContain("Export session");
    await app.press("label:Context window details");
    await app.waitFor("Export session");
  });

  test("a locked model offers no other model, only its thinking level", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:Switch to a locked model");
    await app.press("label:Gemini Pro. Start a new CodexCloud agent to choose a different model.");
    await app.waitFor("Thinking");
    expect(app.texts()).toContain("Start a new CodexCloud agent to choose a different model.");
    expect(app.shows("label:Search models")).toBe(false);
  });

  test("queues while a turn runs and clears the draft", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.type("label:Message", "hello there");
    await app.press("label:Queue");
    expect(log(app)).toContain("send:queue:hello there");
    expect(app.value("label:Message")).toBe("");
  });

  test("lists what completes @, moves with the arrows and inserts with Enter", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.type("label:Message", "see @s");
    await app.waitFor("label:Suggestion src/app.ts");
    await app.keyboard.press("up");
    await app.keyboard.press("enter");
    expect(app.value("label:Message")).toBe('see "src"');
    expect(log(app)).not.toContain("send:");
    expect(app.shows("label:Suggestion src")).toBe(false);
  });

  test("Tab takes the selected entry, Escape closes a command list", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.type("label:Message", "@a");
    await app.keyboard.press("tab");
    expect(app.value("label:Message")).toBe('"src/app.ts"');
    await app.clear("label:Message");
    await app.type("label:Message", "/re");
    await app.waitFor("label:Suggestion /review");
    await app.keyboard.press("escape");
    expect(app.shows("label:Suggestion /review")).toBe(false);
  });

  test("an input method's composition keeps every key to itself", async () => {
    const app = await open("./composer.fixture.tsx", { ...desktop, platform: "macos" });
    await app.type("label:Message", "@a");
    await app.compose("label:Message", "ni");
    await app.keyboard.press("tab");
    expect(log(app)).toContain("composing:@a");
    expect(log(app)).not.toContain("key:");
    await app.compose("label:Message", "");
  });

  test("runs /btw as a side question, not a prompt", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.type("label:Message", "/btw why");
    await app.press("label:Queue");
    expect(log(app)).toContain("btw:why");
    expect(log(app)).not.toContain("send:");
  });

  test("a failure is a notification card, not a line above the field", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.type("label:Message", "/btw while busy");
    await app.press("label:Queue");
    await app.waitFor("/btw failed");
    expect(app.texts()).toContain("A side question is still running. Wait for its answer or stop it first.");
    expect(app.texts().filter((text) => text.includes("still running")).length).toBe(1);
    expect(app.texts()).not.toContain("Open");
  });

  test("opens the queue and the subagent list", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("2 queued");
    expect(app.texts()).toContain("queued message 1");
    expect(app.texts()).toContain("1 needs input");
    await app.press("label:1 needs input, 1 working");
    expect(app.texts()).toContain("Worker a");
  });

  test("fits a phone with separate workflow and model entries", async () => {
    const app = await open("./composer.fixture.tsx");
    expect(app.shows("id:agent-options-trigger")).toBe(true);
    await app.press("Gemini Pro");
    expect(app.texts()).toContain("Model settings");
  });

  test("Enter sends, Up recalls the prompt and Down restores the empty draft", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.type("label:Message", "first prompt");
    await app.submit("label:Message");
    expect(log(app)).toContain("send:queue:first prompt");
    await app.keyboard.press("up");
    await app.waitUntil(() => app.value("label:Message") === "first prompt");
    await app.keyboard.press("down");
    await app.waitUntil(() => app.value("label:Message") === "first prompt" || app.value("label:Message") === "");
    await app.keyboard.press("down");
    await app.waitUntil(() => app.value("label:Message") === "");
  });

  test("Mod+Enter takes the other behavior while a turn runs", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.type("label:Message", "go left");
    await app.keyboard.press("mod+enter");
    expect(log(app)).toContain("send:steer:go left");
  });

  test("completes a slash command with Enter and hints its argument", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.type("label:Message", "/rev");
    await app.waitFor("label:Suggestion /review");
    await app.keyboard.press("enter");
    expect(app.value("label:Message")).toBe("/review ");
    expect(app.texts()).toContain("<pr>");
    expect(log(app)).not.toContain("send:");
  });

  test("asks the Host to withdraw a queued message", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("2 queued");
    await app.press("label:Withdraw to draft >> nth=0");
    expect(log(app)).toContain("remove:q1");
  });

  test("a failed upload holds the message until it is retried or removed", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:Attach draft file and review");
    await app.waitFor("50%");
    expect(app.texts()).toContain("0 review comments");
    expect(app.enabled("label:Queue")).toBe(false);
    await app.press("label:Fail the upload");
    expect(app.texts()).toContain("disk full");
    expect(app.enabled("label:Queue")).toBe(false);
    await app.press("label:Retry spec.ts");
    expect(log(app)).toContain("retry:core-1");
    await app.press("label:Remove spec.ts");
    expect(log(app)).toContain("detach:core-1");
    await app.press("label:Queue");
    expect(log(app)).toContain("with:review");
  });

  test("a refused mode switch says why and shows the real mode again", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    const shown = () => app.texts().join("|");
    await app.press("label:Mode: Accept Edits");
    await app.press("text:Plan");
    await app.waitUntil(() => shown().includes("Could not switch mode"));
    expect(app.shows("label:Mode: Accept Edits")).toBe(true);
  });

  test("an unconfirmed send keeps the text and says so", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:Lose the receipt");
    expect(app.value("label:Message")).toBe("kept words");
    expect(app.texts().join(" ")).toContain("It may have been sent");
    expect(log(app)).not.toContain("send:");
  });

  test("retrying a failed send with the same error still shows a failure card", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:Fail send immediately");
    await app.press("label:Queue");
    await app.waitFor("Host offline");
    await app.press("label:Dismiss card only");
    await app.waitUntil(() => !app.texts().includes("Host offline"));
    await app.press("label:Queue");
    await app.waitFor("Host offline");
    app.dispose();
  });

  test("a failure right before switching agents stays attributed to the failed agent", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:Fail then switch agent");
    await app.waitFor("Switch race");
    // Typing in the newly selected agent must NOT dismiss the previous agent's failure card.
    await app.type("label:Message", "in other");
    expect(app.texts()).toContain("Switch race");
    await app.press("label:Record last notification scope");
    expect(log(app)).toContain("scope:host-local/wks-foundation/agent-foundation");
    app.dispose();
  });

  test("queue dock failure card carries serverId and workspaceId in its scope", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("2 queued");
    await app.press("label:Withdraw to draft >> nth=1");
    await app.waitFor("Message not withdrawn");
    await app.press("label:Record last notification scope");
    expect(log(app)).toContain("scope:host-local/wks-foundation/agent-foundation");
    app.dispose();
  });

  test("stops a subagent only after confirming", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:1 needs input, 1 working");
    await app.press("label:Stop Worker a");
    expect(log(app)).not.toContain("stop:a");
    expect(app.texts()).toContain("Stop this agent?");
    await app.press("text:Stop");
    expect(log(app)).toContain("stop:a");
  });

  test("the subagents panel does not come back open once its pill went away", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:1 needs input, 1 working");
    expect(app.texts()).toContain("Worker a");
    await app.press("label:Lose or regain the subagents");
    await app.press("label:Lose or regain the subagents");
    expect(app.texts()).toContain("1 needs input");
    expect(app.texts()).not.toContain("Worker a");
  });

  test("dictation replaces the input and inserts the transcript", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:Dictate");
    expect(app.texts()).toContain("01:05");
    expect(app.shows("label:Message")).toBe(false);
    await app.press("label:Insert into draft");
    expect(app.value("label:Message")).toBe("spoken words");
  });

  test("realtime voice floats its own bar and stopping cancels the turn", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:Start voice conversation");
    expect(app.texts()).toContain("Listening");
    await app.press("label:Mute");
    expect(app.texts()).toContain("Muted");
    await app.press("label:Stop voice");
    expect(app.texts()).not.toContain("Muted");
    expect(log(app)).toContain("cancel:agent-foundation");
  });

  test("dictation and voice stay with the agent they started on", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:Start voice conversation");
    await app.press("label:Switch agent");
    await app.press("label:Stop voice");
    expect(log(app)).toContain("cancel:agent-foundation");

    await app.press("label:Dictate");
    await app.press("label:Insert into draft");
    expect(app.value("label:Message")).toBe("spoken words");
  });

  test("draft tab attaches file bytes & review comments and creates an agent on first send", async () => {
    const app = await open("./composer.fixture.tsx", desktop);
    await app.press("label:Switch to draft");
    await app.press("label:Attach draft file and review");
    expect(app.texts()).toContain("spec.ts");
    expect(app.texts()).toContain("0 review comments");

    await app.type("label:Message", "Please review spec.ts");
    await app.waitUntil(() => app.texts().includes("spec.ts"));
    // The file is still uploading: nothing goes yet.
    expect(app.enabled("label:Send")).toBe(false);
    await app.press("label:Remove spec.ts");
    await app.press("label:Send");
    await app.waitUntil(() => log(app).includes("created:agent-from-draft"));
    expect(log(app)).toContain("create:wks-foundation:");
    expect(log(app)).toContain(":review");
  });

  test("collapses controls progressively on narrow desktop widths without overlap or overflow", async () => {
    const assertNoOverlap = (app: Awaited<ReturnType<typeof open>>, maxRight: number, selectors: string[]) => {
      const boxes = selectors
        .map((sel) => ({ sel, box: app.layout(sel) }))
        .filter((entry): entry is { sel: string; box: NonNullable<ReturnType<typeof app.layout>> } => entry.box != null && !entry.box.hidden && entry.box.width > 0);
      expect(boxes.length).toBeGreaterThanOrEqual(2);
      boxes.sort((a, b) => a.box.x - b.box.x);
      for (let i = 0; i < boxes.length; i += 1) {
        const cur = boxes[i]!;
        expect(cur.box.x).toBeGreaterThanOrEqual(-1);
        expect(cur.box.x + cur.box.width).toBeLessThanOrEqual(maxRight + 1);
        if (i > 0) {
          const prev = boxes[i - 1]!;
          expect(prev.box.x + prev.box.width).toBeLessThanOrEqual(cur.box.x + 1);
        }
      }
    };

    // Medium-narrow desktop pane (320px inside 900px window): drops mode & model text labels to icons only; nothing overlaps.
    const app = await open("./composer.fixture.tsx", { width: 900, height: 640, platform: "macos" });
    await app.press("label:Set width 320");
    await app.waitUntil(() => !app.texts().includes("Gemini Pro"));
    expect(app.texts()).not.toContain("Accept Edits");
    expect(app.texts()).not.toContain("High");
    assertNoOverlap(app, 332, [
      "label:Attach",
      "label:Mode: Accept Edits",
      "label:Gemini Pro High",
      "label:Context window details",
      "label:Dictate",
      "label:Stop turn",
      "label:Queue",
    ]);

    // A long model name gives way; what follows it stays inside.
    await app.press("label:Long model at width 400");
    await app.waitUntil(() => app.texts().some((text) => text.includes("a-custom-model")));
    assertNoOverlap(app, 412, [
      "label:Attach",
      "label:Mode: Accept Edits",
      "label:Dictate",
      "label:Stop turn",
      "label:Queue",
    ]);
    await app.press("label:Back to the first agent");

    // A narrow split pane keeps separate mode and model icons without overlaps.
    await app.press("label:Set width 200");
    await app.waitUntil(() => !app.texts().includes("Gemini Pro"));
    expect(app.shows("label:Mode: Accept Edits")).toBe(true);
    expect(app.texts()).not.toContain("Accept Edits");
    expect(app.texts()).not.toContain("Gemini Pro");
    expect(app.shows("label:Context window details")).toBe(false);
    assertNoOverlap(app, 212, [
      "label:Attach",
      "label:Mode: Accept Edits",
      "label:Gemini Pro High",
      "label:Stop turn",
      "label:Queue",
    ]);

    // Permissions stay reachable through their own entry.
    await app.press("label:Mode: Accept Edits");
    await app.waitFor("id:agent-permission-options");
    expect(app.texts()).toContain("Accept Edits");
    app.dispose();
  });
});
