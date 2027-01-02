// Redacted App Diagnostic report collection and Test Audio playback for Settings → Diagnostics.

import { DesktopHost } from "ait-desktop-host";
import { platform, Sound } from "nsh";

import type { AitStorePort, HostProfile } from "@/contracts";

import { readClientVersionInfo } from "./app-prefs";

interface DiagnosticEntry {
  readonly label: string;
  readonly value: string;
}

function formatSection(title: string, entries: readonly DiagnosticEntry[]): string {
  return [title, ...entries.map((entry) => `  ${entry.label}: ${entry.value}`)].join("\n");
}

function collectSensitiveHostValues(hosts: readonly HostProfile[]): string[] {
  const values = new Set<string>();
  for (const host of hosts) {
    for (const ep of host.endpoints) {
      if (ep.token) values.add(ep.token);
      if (ep.uri) values.add(ep.uri);
      if (ep.host) values.add(ep.host);
    }
  }
  return [...values].filter((v) => v.trim().length > 0);
}

/** Redacts tokens, credentials, secrets, private URIs, and email addresses from diagnostic output. */
export function redactDiagnosticText(
  report: string,
  hosts: readonly HostProfile[] = [],
): string {
  let redacted = report;
  for (const value of collectSensitiveHostValues(hosts)) {
    redacted = redacted.split(value).join("[redacted]");
  }
  return redacted
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, "$1 [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/(ait|paseo):\/\/\S+/gi, "$1://[redacted]")
    .replace(
      /([?&](?:password|token|secret|key|publicKey|daemonPublicKeyB64)=)[^&\s"']+/gi,
      "$1[redacted]",
    )
    .replace(
      /(["']?(?:password|(?:access|refresh)[_-]?token|token|secret|authorization|api[_-]?key|daemonPublicKeyB64|relayKey)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}]+)/gi,
      "$1[redacted]",
    )
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]");
}

function describeKind(kind: string): string {
  switch (kind) {
    case "directTcp":
      return "direct TCP";
    case "directSocket":
      return "local socket";
    case "directPipe":
      return "local pipe";
    case "remoteSsh":
      return "remote SSH";
    case "accountRelay":
      return "account relay";
    case "shared":
      return "shared";
    default:
      return kind || "unknown";
  }
}

export interface CollectDiagnosticDeps {
  readonly isDesktop?: boolean;
  readonly readDesktopLog?: () => Promise<string | null>;
  readonly readDaemonStatus?: () => {
    readonly phase: string;
    readonly version?: string | null;
    readonly owned?: boolean;
    readonly failure?: { readonly code: string; readonly message: string } | null;
  } | null;
  readonly readShellEnv?: () => {
    readonly source: string;
    readonly durationMs: number;
    readonly error?: string | null;
  } | null;
}

export async function collectAppDiagnosticReport(
  store: Pick<AitStorePort, "hosts" | "hostSnapshot" | "providers">,
  deps?: CollectDiagnosticDeps,
): Promise<string> {
  const versionInfo = readClientVersionInfo();
  const hosts = store.hosts();
  const sections: string[] = [];

  const isDesktop = deps?.isDesktop ?? platform.desktop;

  sections.push(
    formatSection("Ait app diagnostics", [
      { label: "Collected at", value: new Date().toISOString() },
      { label: "App version", value: versionInfo.version ?? "unknown" },
      { label: "NSH version", value: versionInfo.nshVersion ?? "unknown" },
      { label: "Platform", value: `${platform.os}${platform.version ? ` ${platform.version}` : ""}` },
      { label: "Desktop app", value: String(isDesktop) },
      { label: "Saved hosts", value: String(hosts.length) },
    ]),
  );

  if (isDesktop) {
    const desktopEntries: DiagnosticEntry[] = [];
    try {
      const daemon = deps?.readDaemonStatus
        ? deps.readDaemonStatus()
        : DesktopHost.isSupported()
          ? DesktopHost.status()
          : null;
      if (daemon) {
        desktopEntries.push(
          { label: "Built-in daemon", value: daemon.phase },
          { label: "Daemon version", value: daemon.version ?? "unknown" },
        );
        if (daemon.failure) {
          desktopEntries.push({
            label: "Daemon failure",
            value: `${daemon.failure.code}: ${daemon.failure.message}`,
          });
        }
      }
    } catch {
      desktopEntries.push({ label: "Built-in daemon", value: "unavailable" });
    }

    try {
      const shellEnv = deps?.readShellEnv
        ? deps.readShellEnv()
        : DesktopHost.isSupported()
          ? DesktopHost.shellEnv()
          : null;
      if (shellEnv) {
        desktopEntries.push(
          { label: "Shell env", value: `${shellEnv.source} (${shellEnv.durationMs}ms)` },
          ...(shellEnv.error ? [{ label: "Shell env error", value: shellEnv.error }] : []),
        );
      }
    } catch {
      // Ignore unavailable shell env outside desktop host.
    }

    if (desktopEntries.length > 0) {
      sections.push(formatSection("Desktop", desktopEntries));
    }

    try {
      const logTail = deps?.readDesktopLog
        ? await deps.readDesktopLog()
        : DesktopHost.isSupported()
          ? await DesktopHost.readLog(2048).catch(() => null)
          : null;
      if (logTail && logTail.trim().length > 0) {
        const lines = logTail.trim().split("\n").slice(-20);
        sections.push(["Daemon log (tail)", ...lines.map((line) => `  ${line}`)].join("\n"));
      }
    } catch {
      // Ignore log read errors when daemon has not run.
    }
  }

  for (const host of hosts) {
    const snap = store.hostSnapshot(host.id);
    const providers = store.providers(host.id);
    const entries: DiagnosticEntry[] = [
      { label: "Server ID", value: host.id },
      { label: "Status", value: snap?.status ?? "idle" },
      { label: "Daemon version", value: host.daemonVersion ?? "unknown" },
      { label: "Preferred connection", value: describeKind(host.preferredKind) },
      {
        label: "Latency",
        value: snap?.latencyMs != null ? `${Math.round(snap.latencyMs)}ms` : "unknown",
      },
      { label: "Last error", value: snap?.errorMessage ?? "none" },
      {
        label: "Providers",
        value:
          providers.length > 0
            ? providers.map((p) => `${p.id} (${p.status})`).join(", ")
            : "none",
      },
    ];
    host.endpoints.forEach((ep, index) => {
      entries.push({
        label: `Connection ${index + 1}`,
        value: [
          describeKind(ep.kind),
          ep.active ? "active" : "inactive",
          ep.latencyMs != null ? `latency=${Math.round(ep.latencyMs)}ms` : null,
        ]
          .filter(Boolean)
          .join(", "),
      });
    });
    sections.push(formatSection(`Host: ${host.name}`, entries));
  }

  return redactDiagnosticText(sections.join("\n\n"), hosts);
}

/** Synthesizes a valid 16-bit mono PCM WAV buffer with a gentle sine chime for speaker testing. */
export function generateTestToneWav(opts?: {
  readonly frequencyHz?: number;
  readonly durationSec?: number;
  readonly sampleRate?: number;
}): Uint8Array {
  const sampleRate = opts?.sampleRate ?? 22050;
  const durationSec = opts?.durationSec ?? 0.35;
  const frequencyHz = opts?.frequencyHz ?? 523.25; // C5
  const numSamples = Math.max(1, Math.floor(sampleRate * durationSec));
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  const fadeSamples = Math.min(Math.floor(sampleRate * 0.03), Math.floor(numSamples / 4));
  for (let i = 0; i < numSamples; i++) {
    let envelope = 1;
    if (i < fadeSamples) envelope = i / fadeSamples;
    else if (i > numSamples - fadeSamples) envelope = (numSamples - i) / fadeSamples;
    const sample = Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * 0.35 * envelope;
    view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(sample * 32767))), true);
  }

  return new Uint8Array(buffer);
}

export interface TestAudioPlayer {
  available(): Promise<boolean>;
  load(bytes: Uint8Array): Promise<{ play(opts?: { volume?: number }): void; dispose(): void }>;
}

export async function playTestAudioTone(
  player: TestAudioPlayer = Sound,
): Promise<{ readonly ok: boolean; readonly message: string }> {
  try {
    const ok = await player.available();
    if (!ok) {
      return {
        ok: false,
        message: "Playback failed: audio output is unavailable on this platform.",
      };
    }
    const wav = generateTestToneWav();
    const sound = await player.load(wav);
    sound.play({ volume: 0.6 });
    return { ok: true, message: "Test tone played." };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `Playback failed: ${msg}` };
  }
}
