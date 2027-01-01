import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 900, height: 4000, platform: "linux" } as const;

/** Answers the confirmation and waits until it is gone: it covers the page while it closes. */
async function answer(app: Awaited<ReturnType<typeof open>>, button: "Confirm" | "Dismiss") {
  await app.press(`label:${button}`);
  await app.waitUntil(() => !app.shows(`label:${button}`));
}

async function start(scenario: string) {
  const app = await open("bots.fixture.tsx", OPEN);
  await app.press(`text:scenario ${scenario}`);
  const log = () => app.texts("label:log").join("\n");
  const logged = (text: string) => app.waitUntil(() => log().includes(text));
  return { app, log, logged };
}

describe("states", () => {
  test("offline and old Hosts say so and send nothing", async () => {
    const offline = await start("offline");
    await offline.app.waitFor("Connect to this host to use Bots.");
    offline.app.dispose();
    const old = await start("old");
    await old.app.waitFor("Update this host to use Bots.");
    old.app.dispose();
  });
});

describe("the Bots page", () => {
  test("lists the workspaces with a Bot and opens the chosen one", async () => {
    const { app } = await start("directory");
    await app.waitFor("label:Open the Bot in NSH UI Foundation");
    expect(app.texts()).toContain("Active");
    await app.press("label:Open the Bot in NSH UI Foundation");
    await app.waitUntil(() => app.texts("label:opened").join("").includes("bots"));
    app.dispose();
  });
});

describe("setup and settings", () => {
  test("first setup sends the default profile, then opens the chat", async () => {
    const { app, log, logged } = await start("setup");
    await app.press("label:Enable Bot");
    await app.waitUntil(() => app.enabled("text:Set up Bot"));
    await app.press("text:Set up Bot");
    await logged("setup");
    expect(log()).toContain('"provider":"claude"');
    expect(log()).toContain('"manageScope":"bot"');
    expect(log()).toContain('"wakeScope":"own"');
    await app.waitFor("Send a message to start a conversation.");
    app.dispose();
  });

  test("permissions save as they change; memory, pause, resume and removal", async () => {
    const { app, log, logged } = await start("active");
    await app.press("label:Settings");
    await app.waitFor("text:Manager");
    await app.press("text:Observe");
    await logged('permissions {"groups":["observe"]');
    await app.type("label:Memory", " and coffee");
    await app.press("text:Save memory");
    await logged('memory "likes tea and coffee" "r1"');
    await app.waitFor("Worker done");
    await app.waitUntil(() => app.texts().join("\n").includes("Not delivered: hourly wake limit reached"));

    await app.press("label:Enable Bot");
    await logged("pause");
    await app.waitFor("Resume the Bot to make changes.");
    await app.press("label:Enable Bot");
    await logged("resume");

    await app.press("text:Remove Bot");
    await answer(app, "Dismiss");
    expect(log()).not.toContain("remove");
    await app.press("text:Remove Bot");
    await answer(app, "Confirm");
    await logged("remove");
    await app.waitFor("label:Enable Bot");
    app.dispose();
  });
});

describe("chat", () => {
  test("sends a message and shows the reply, then resets", async () => {
    const { app, logged } = await start("active");
    await app.type("label:Message", "hi there");
    await app.press("text:Send");
    await logged('send "hi there" true');
    await app.waitUntil(() => app.texts().join("\n").includes("Hello from the Bot"));
    await app.press("label:Reset conversation");
    await answer(app, "Confirm");
    await logged("reset");
    app.dispose();
  });

  test("shows a turn's pictures and closes the session tab a reset retires", async () => {
    const { app, logged } = await start("pictured");
    await logged('picture "/home/u/.ait/pictures/a.png"');
    await app.waitFor("label:Open image");
    await app.press("text:Bot session");
    const tabs = () => app.texts("label:panels").join("");
    await app.waitUntil(() => tabs().includes("host-local/session-1"));
    await app.press("label:Reset conversation");
    await answer(app, "Confirm");
    await logged("reset");
    await app.waitUntil(() => !tabs().includes("session-1"));
    app.dispose();
  });

  test("a picture can be pasted, and nothing else", async () => {
    const { app } = await start("active");
    const file = (name: string) => new URL(`./fixtures/${name}`, import.meta.url).href;
    await app.waitUntil(() => app.enabled("label:Message"));
    await app.paste("label:Message", { files: [file("dot.png")] });
    await app.waitFor("dot.png ×");
    await app.press("label:Remove image");
    await app.waitUntil(() => !app.shows("dot.png ×"));
    await app.paste("label:Message", { files: [file("note.txt")] });
    await app.waitFor("Bots accept only pictures.");
    app.dispose();
  });

  test("a failed send keeps the text and retries under the same identity", async () => {
    const { app, log, logged } = await start("flaky");
    await app.type("label:Message", "again");
    await app.press("text:Send");
    await app.waitFor("Connection lost");
    await app.press("text:Send");
    await app.waitUntil(() => app.texts().join("\n").includes("Hello from the Bot"));
    const ids = log().split("\n").filter((line) => line.startsWith("sendId"));
    expect(ids.length).toBe(2);
    expect(ids[0]).toBe(ids[1]);
    await logged("send");
    app.dispose();
  });

  test("a running turn can be stopped", async () => {
    const { app, logged } = await start("running");
    await app.type("label:Message", "work");
    await app.press("text:Send");
    await app.waitFor("Working…");
    await app.press("label:Stop turn");
    await logged("cancel");
    await app.waitFor("Cancelled");
    app.dispose();
  });
});

describe("tasks", () => {
  test("answers a blocked worker and closes the task", async () => {
    const { app, logged } = await start("tickets");
    await app.waitUntil(() => app.texts().join("\n").includes("1 waiting on you · 1 open"));
    await app.press("label:Tasks");
    await app.press("Fix the build");
    await app.waitFor("Which branch?");
    await app.type("label:Answer the agent's question", "main");
    await app.press("text:Send answer");
    await logged('answer "agent-1" "main"');
    await app.waitUntil(() => app.texts().join("\n").includes("Answer saved."));
    await app.press("text:Mark done");
    await logged('ticket "done"');
    app.dispose();
  });
});
