import { describe, expect, test } from "nsh/test";

import type { WorkspaceScriptDescriptor } from "@/contracts";

import { extractScriptPort, summarizeWorkspaceScripts } from "./ScriptsMenu";

function script(patch: Partial<WorkspaceScriptDescriptor>): WorkspaceScriptDescriptor {
  return {
    id: "dev",
    name: "dev",
    kind: "service",
    command: "npm run dev",
    status: "idle",
    ...patch,
  };
}

describe("workspace scripts summary", () => {
  test("extracts port from service URLs", () => {
    expect(extractScriptPort("http://localhost:3000")).toBe(":3000");
    expect(extractScriptPort("http://127.0.0.1:5173/app")).toBe(":5173");
    expect(extractScriptPort("https://example.com")).toBeNull();
    expect(extractScriptPort(undefined)).toBeNull();
  });

  test("summarizes idle, single running with port, multiple running, and failed scripts", () => {
    const idle = summarizeWorkspaceScripts([script({ status: "idle" })]);
    expect(idle.label).toBeNull();
    expect(idle.hasRunningOrFailed).toBe(false);
    expect(idle.tone).toBe("idle");

    const singleRunning = summarizeWorkspaceScripts([
      script({ id: "web", name: "web", status: "healthy", url: "http://localhost:3000" }),
      script({ id: "api", name: "api", status: "idle" }),
    ]);
    expect(singleRunning.label).toBe("web :3000");
    expect(singleRunning.tone).toBe("healthy");
    expect(singleRunning.hasRunningOrFailed).toBe(true);

    const multiRunning = summarizeWorkspaceScripts([
      script({ id: "web", name: "web", status: "healthy", url: "http://localhost:3000" }),
      script({ id: "api", name: "api", status: "running", url: "http://localhost:8080" }),
    ]);
    expect(multiRunning.label).toBe("2 running");
    expect(multiRunning.tone).toBe("running");

    const failed = summarizeWorkspaceScripts([
      script({ id: "api", name: "api", status: "error", exitCode: 1 }),
    ]);
    expect(failed.label).toBe("api failed");
    expect(failed.tone).toBe("error");
    expect(failed.dotClass).toBe("bg-destructive");
    expect(failed.hasRunningOrFailed).toBe(true);

    const runningAndFailed = summarizeWorkspaceScripts([
      script({ id: "web", name: "web", status: "healthy", url: "http://localhost:3000" }),
      script({ id: "api", name: "api", status: "error", exitCode: 1 }),
    ]);
    expect(runningAndFailed.label).toBe("web :3000 · 1 failed");
    expect(runningAndFailed.tone).toBe("error");
    expect(runningAndFailed.dotClass).toBe("bg-destructive");
  });
});
