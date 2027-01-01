import { describe, expect, open, test } from "nsh/test";

import type { HostEndpoint, HostProfile } from "@/contracts";

import { validateSshUri } from "./AddHostModals";
import { activeConnectionLabel } from "./HostPicker";

describe("the built-in daemon card", () => {
  test("shows the daemon, its log and the refusal of an external one", async () => {
    const app = await open("./hosts.fixture.tsx", { width: 900, height: 900, platform: "linux" });
    await app.waitFor("Running · PID 41 · 1.0.0");
    await app.waitFor("Attached to an existing daemon");
    await app.press("View logs");
    await app.waitFor("a line of daemon.log");

    app.onDialog(() => "Stop daemon");
    await app.press("label:Stop daemon");
    await app.waitUntil(() => app.texts().join("\n").includes("will not be stopped"));
    expect(app.texts().join("\n")).toContain("asked: stop 41 7");
    await app.waitFor("Running · PID 41 · 1.0.0");
  });

  test("shows a failure and starts again", async () => {
    const app = await open("./hosts.fixture.tsx", { width: 900, height: 900, platform: "linux" });
    let answer = "Cancel";
    app.onDialog(() => answer);
    await app.press("label:Restart daemon");
    await app.waitFor("Running · PID 41 · 1.0.0");
    expect(app.texts().join("\n")).not.toContain("restart 41");

    answer = "Restart";
    await app.press("label:Restart daemon");
    await app.waitFor("aitd ended by itself");
    await app.waitFor("panic in the log");
    await app.press("label:Start daemon");
    await app.waitFor("Running · PID 42 · 1.0.0");
  });
});

describe("SSH targets", () => {
  test("are read as the original reads them", () => {
    expect(validateSshUri("devbox")).toEqual({ ok: true, target: "devbox" });
    expect(validateSshUri("ssh://me@box:2222?daemonPort=8000")).toEqual({
      ok: true,
      target: "me@box",
      sshPort: 2222,
      daemonPort: 8000,
    });
    expect(validateSshUri("-oProxyCommand=x").ok).toBe(false);
    expect(validateSshUri("me@box:70000").ok).toBe(false);
    expect(validateSshUri("ssh://me@box/path").ok).toBe(false);
  });
});

describe("a Host's connection in the picker", () => {
  const label = (endpoint: Partial<HostEndpoint>, live = true) =>
    activeConnectionLabel(
      { endpoints: [{ id: "e", ...endpoint }] } as unknown as HostProfile,
      live ? ({ activeEndpointId: "e" } as never) : undefined,
    );

  test("reads as the original's picker", () => {
    expect(label({ kind: "directSocket" })).toBe("Local");
    expect(label({ kind: "accountRelay" })).toBe("Relay");
    expect(label({ kind: "directTcp", host: "server.example.com", port: 443 })).toBe("server.example.com");
    expect(label({ kind: "directTcp", host: "127.0.0.1", port: 6767 })).toBe("127.0.0.1:6767");
    expect(label({ kind: "remoteSsh", uri: "ssh://me@box" })).toBe("me@box");
    expect(label({ kind: "directTcp", host: "box", port: 1 }, false)).toBe(undefined);
  });
});
