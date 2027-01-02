import { describe, expect, test } from "nsh/test";

import { createMockAitStore, type HostProfile } from "@/contracts";

import {
  collectAppDiagnosticReport,
  generateTestToneWav,
  playTestAudioTone,
  redactDiagnosticText,
} from "./diagnostics";

describe("app diagnostics redaction and audio test", () => {
  test("redacts bearer tokens, api keys, passwords, uris, host secrets, and email addresses", () => {
    const hosts: HostProfile[] = [
      {
        id: "srv-1",
        name: "Studio",
        isLocal: false,
        preferredKind: "directTcp",
        endpoints: [
          {
            id: "ep-1",
            kind: "directTcp",
            label: "private",
            uri: "https://secret-host.internal:7316",
            host: "secret-host.internal",
            token: "super-secret-daemon-token",
          },
        ],
      },
    ];

    const raw = [
      "Header: Bearer abc123.xyz456_token",
      "Account: alice.smith@company.example.com",
      "Deep link: ait://pair?token=pairsecret99&key=mykey123",
      'Config: {"api_key": "sk-live-987654321", "password": "hunter2"}',
      "Host endpoint: https://secret-host.internal:7316 with super-secret-daemon-token",
    ].join("\n");

    const redacted = redactDiagnosticText(raw, hosts);
    expect(redacted).not.toContain("abc123.xyz456_token");
    expect(redacted).not.toContain("alice.smith@company.example.com");
    expect(redacted).not.toContain("pairsecret99");
    expect(redacted).not.toContain("sk-live-987654321");
    expect(redacted).not.toContain("hunter2");
    expect(redacted).not.toContain("secret-host.internal");
    expect(redacted).not.toContain("super-secret-daemon-token");
    expect(redacted).toContain("Bearer [redacted]");
    expect(redacted).toContain("[redacted-email]");
    expect(redacted).toContain("ait://[redacted]");
  });

  test("collectAppDiagnosticReport collects client, desktop, host info and redacts logs", async () => {
    const store = createMockAitStore();
    const report = await collectAppDiagnosticReport(store, {
      isDesktop: true,
      readDaemonStatus: () => ({ phase: "running", version: "0.4.3", owned: true, failure: null }),
      readShellEnv: () => ({ source: "login_shell", durationMs: 12, error: null }),
      readDesktopLog: async () => "user bob@example.com connected with Bearer secret-token-xyz",
    });

    expect(report).toContain("Ait app diagnostics");
    expect(report).toContain("Host:");
    expect(report).not.toContain("bob@example.com");
    expect(report).not.toContain("secret-token-xyz");
    expect(report).toContain("[redacted-email]");
    expect(report).toContain("Bearer [redacted]");
  });

  test("generateTestToneWav produces a valid RIFF/WAVE PCM header and playTestAudioTone handles available/unavailable", async () => {
    const wav = generateTestToneWav();
    expect(wav.length).toBeGreaterThan(44);
    expect(String.fromCharCode(wav[0]!, wav[1]!, wav[2]!, wav[3]!)).toBe("RIFF");
    expect(String.fromCharCode(wav[8]!, wav[9]!, wav[10]!, wav[11]!)).toBe("WAVE");

    let played = 0;
    const okRes = await playTestAudioTone({
      available: async () => true,
      load: async () => ({
        play: () => {
          played += 1;
        },
        dispose: () => {},
      }),
    });
    expect(okRes.ok).toBe(true);
    expect(played).toBe(1);

    const unavailableRes = await playTestAudioTone({
      available: async () => false,
      load: async () => {
        throw new Error("should not load");
      },
    });
    expect(unavailableRes.ok).toBe(false);
    expect(unavailableRes.message).toContain("Playback failed");
  });
});
