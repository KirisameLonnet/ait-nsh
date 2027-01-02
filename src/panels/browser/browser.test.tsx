import { describe, expect, open, test } from "nsh/test";

import {
  ARIA_SNAPSHOT_SCRIPT_MARKER,
  BROWSER_VIEWPORT_PRESETS,
  type BrowserAutomationController,
  browserPanelRegistration,
  consumeBrowserElementPick,
  getBrowserController,
  isLoopbackBrowserUrl,
  isSupportedBrowserProtocol,
  listBrowserControllers,
  normalizeBrowserUrl,
  parseBrowserBridgeMessage,
  pendingBrowserElementPick,
  registerBrowserController,
  renderAriaSnapshot,
  requestBrowserElementPick,
  resolveAddressInput,
  rewriteBrowserUrl,
  setBrowserUrlRewriter,
  toBrowserElementAttachment,
} from "./index";

describe("Shard F-UI browser panel & bridge", () => {
  test("defines all 14 responsive and device viewport presets", () => {
    expect(BROWSER_VIEWPORT_PRESETS.length).toBe(14);
    expect(BROWSER_VIEWPORT_PRESETS[0]?.id).toBe("responsive");
    expect(BROWSER_VIEWPORT_PRESETS.some((p) => p.id === "iphone-14" && p.width === 390)).toBe(true);
    expect(BROWSER_VIEWPORT_PRESETS.some((p) => p.id === "pixel-7" && p.width === 412)).toBe(true);
    expect(BROWSER_VIEWPORT_PRESETS.some((p) => p.id === "desktop-1440" && p.width === 2560)).toBe(true);
  });

  test("resolves URLs vs search queries accurately", () => {
    expect(normalizeBrowserUrl("localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeBrowserUrl("example.com/docs")).toBe("https://example.com/docs");
    expect(resolveAddressInput("localhost:5173/app")).toBe("http://localhost:5173/app");
    expect(resolveAddressInput("nsh webview docs")).toBe(
      "https://www.google.com/search?q=nsh+webview+docs",
    );
    expect(isSupportedBrowserProtocol("https://ait-app.com")).toBe(true);
    expect(isSupportedBrowserProtocol("http://localhost:3000")).toBe(true);
    expect(isSupportedBrowserProtocol("file:///etc/passwd")).toBe(false);
    expect(isSupportedBrowserProtocol("javascript:alert(1)")).toBe(false);
  });

  test("rewrites remote workspace localhost URLs via runtime tunnel hook", () => {
    const restore = setBrowserUrlRewriter((ctx) => {
      if (ctx.url.startsWith("http://localhost:3000")) {
        return {
          physicalUrl: ctx.url.replace("http://localhost:3000", "http://127.0.0.1:54321"),
          logicalUrl: ctx.url,
          tunneled: true,
          tunnelLabel: "Tunnel :3000",
        };
      }
      return null;
    });
    try {
      const mapped = rewriteBrowserUrl({
        serverId: "host-remote",
        workspaceId: "wks-1",
        browserId: "br-1",
        url: "http://localhost:3000/dashboard",
      });
      expect(mapped.tunneled).toBe(true);
      expect(mapped.physicalUrl).toBe("http://127.0.0.1:54321/dashboard");
      expect(mapped.logicalUrl).toBe("http://localhost:3000/dashboard");
      expect(mapped.tunnelLabel).toBe("Tunnel :3000");
    } finally {
      restore();
    }

    const direct = rewriteBrowserUrl({
      serverId: "host-remote",
      workspaceId: "wks-1",
      browserId: "br-1",
      url: "http://localhost:3000/dashboard",
    });
    expect(direct.tunneled).toBe(false);
    expect(direct.physicalUrl).toBe("http://localhost:3000/dashboard");
  });

  test("parses bridge element-picker messages and builds ComposerAttachment", () => {
    const raw = JSON.stringify({
      __aitBrowserBridge: true,
      kind: "element_selected",
      sessionToken: "tok-1",
      payload: {
        selector: "#submit-btn",
        tagName: "button",
        role: "button",
        ariaLabel: "Submit form",
        textExcerpt: "Submit",
        url: "http://localhost:3000",
        boundingBox: { x: 10.4, y: 20.6, width: 120.2, height: 36.1 },
      },
    });
    const parsed = parseBrowserBridgeMessage(raw);
    expect(parsed?.kind).toBe("element_selected");
    if (parsed?.kind === "element_selected") {
      const att = toBrowserElementAttachment(parsed.payload);
      expect(att.kind).toBe("browser_element");
      if (att.kind === "browser_element") {
        expect(att.annotation.selector).toBe("#submit-btn");
        expect(att.annotation.tagName).toBe("button");
        expect(att.annotation.textExcerpt).toBe("Submit");
        expect(att.annotation.boundingBox?.width).toBe(120);
        expect(att.annotation.note?.includes("role=button")).toBe(true);
      }
    }
  });

  test("renders ARIA snapshot JSON into YAML with @e refs", () => {
    const rendered = renderAriaSnapshot({
      marker: ARIA_SNAPSHOT_SCRIPT_MARKER,
      root: {
        kind: "role",
        role: "document",
        name: "Demo",
        children: [
          {
            kind: "role",
            role: "button",
            name: "Save",
            ref: "@e1",
            attributes: [],
            children: [],
          },
        ],
      },
      refs: [
        {
          ref: "@e1",
          fingerprint: {
            role: "button",
            name: "Save",
            tagName: "button",
            type: "button",
            ariaLabel: "",
          },
        },
      ],
      truncated: false,
      stats: { nodeCount: 2, refCount: 1, textLength: 0 },
    });
    expect(rendered.format).toBe("aria-yaml");
    expect(rendered.snapshot.includes('- button "Save" [ref=@e1]')).toBe(true);
    expect(rendered.refs.length).toBe(1);
  });

  test("registers panel metadata and automation controller registry cleanly", () => {
    expect(browserPanelRegistration.kind).toBe("browser");
    expect(browserPanelRegistration.allowedZones).toEqual(["center", "right", "bottom"]);

    const stub = {
      browserId: "br-test",
      serverId: "host-local",
      workspaceId: "wks-1",
    } as unknown as BrowserAutomationController;

    const off = registerBrowserController("br-test", stub);
    expect(getBrowserController("br-test")).toBe(stub);
    expect(listBrowserControllers("wks-1").length).toBe(1);
    off();
    expect(getBrowserController("br-test")).toBe(undefined);
  });

  test("ADR-005 blocks remote localhost/127.0.0.1/[::1] when tunnel is unavailable or throws", () => {
    expect(isLoopbackBrowserUrl("http://localhost:3000")).toBe(true);
    expect(isLoopbackBrowserUrl("http://127.0.0.1:8080/api")).toBe(true);
    expect(isLoopbackBrowserUrl("http://[::1]:5173/")).toBe(true);
    expect(isLoopbackBrowserUrl("https://example.com")).toBe(false);

    for (const url of [
      "http://localhost:3000/app",
      "http://127.0.0.1:5173/dev",
      "http://[::1]:8000/health",
    ]) {
      const blocked = rewriteBrowserUrl({
        serverId: "host-remote",
        workspaceId: "wks-1",
        browserId: "br-1",
        url,
        isRemoteHost: true,
      });
      expect(blocked.blocked).toBe(true);
      expect(blocked.tunneled).toBe(false);
      expect(blocked.physicalUrl).toBe("");
      expect(blocked.logicalUrl).toBe(url);
      expect(Boolean(blocked.errorMessage)).toBe(true);
    }

    const restore = setBrowserUrlRewriter(() => {
      throw new Error("tunnel daemon disconnected");
    });
    try {
      const failed = rewriteBrowserUrl({
        serverId: "host-remote",
        workspaceId: "wks-1",
        browserId: "br-1",
        url: "http://127.0.0.1:3000",
        isRemoteHost: true,
      });
      expect(failed.blocked).toBe(true);
      expect(failed.physicalUrl).toBe("");
      expect(failed.errorMessage?.includes("tunnel daemon disconnected")).toBe(true);
    } finally {
      restore();
    }

    // Non-loopback URLs on remote hosts still open directly without a tunnel.
    const external = rewriteBrowserUrl({
      serverId: "host-remote",
      workspaceId: "wks-1",
      browserId: "br-1",
      url: "https://example.com/docs",
      isRemoteHost: true,
    });
    expect(external.blocked).toBe(undefined);
    expect(external.physicalUrl).toBe("https://example.com/docs");
  });

  test("ADR-005 BrowserPanel displays tunnel error state & Retry instead of local fallback", async () => {
    const app = await open("./browser.fixture.tsx", {
      width: 900,
      height: 640,
      platform: "linux",
    });
    expect(app.texts()).toContain("Remote Localhost Tunnel Unavailable");
    expect(app.texts()).toContain("Retry Tunnel");

    await app.press("label:Set tunnel error");
    await app.press("Retry Tunnel");
    expect(app.texts().some((t) => t.includes("SSH tunnel port forward refused"))).toBe(true);

    await app.press("label:Enable tunnel");
    await app.press("Retry Tunnel");
    await app.waitUntil(() => !app.texts().includes("Remote Localhost Tunnel Unavailable"));
    expect(app.texts()).toContain("Tunnel :3000");
  });

  test("requestBrowserElementPick dispatches and consumes pick requests", () => {
    const seq = requestBrowserElementPick("host-local", "wks-1", "draft-42");
    expect(pendingBrowserElementPick()).toEqual({
      serverId: "host-local",
      workspaceId: "wks-1",
      targetId: "draft-42",
      seq,
    });
    consumeBrowserElementPick(seq);
    expect(pendingBrowserElementPick()).toBe(null);
  });

  test("the page menu lines up its toggle with its plain rows", async () => {
    const app = await open("./annotate.fixture.tsx", { width: 960, height: 680, platform: "macos" });
    await app.press("label:More options");
    await app.waitFor("Private Session");
    const left = (label: string) => app.layout(`text:${label}`)!.x;
    expect(Math.abs(left("Private Session") - left("Copy URL"))).toBeLessThanOrEqual(1);
    expect(Math.abs(left("Clear Session") - left("Copy URL"))).toBeLessThanOrEqual(1);
    app.dispose();
  });

  test("BrowserPanel shows Annotate element (without fake devtools/screenshot buttons) and opens annotation card before attaching", async () => {
    const app = await open("./annotate.fixture.tsx", {
      width: 960,
      height: 680,
      platform: "linux",
    });

    await app.waitFor("label:Annotate element");
    // No fake buttons for unsupported WebView/bridge capabilities.
    expect(app.shows("label:Open browser dev tools")).toBe(false);
    expect(app.shows("label:Screenshot element")).toBe(false);

    // Trigger picked element -> opens BrowserElementAnnotationCard; Cancel dismisses without attaching.
    await app.press("Simulate element pick");
    await app.waitFor("text:Annotate element");
    await app.waitFor("text:<button> · Checkout");
    await app.press("text:Cancel");
    await app.waitUntil(() => !app.texts().includes("Annotate element"));
    expect(app.texts()).toContain("attached:");

    // Pick again, write a note, and press Attach -> attaches browser_element with custom note.
    await app.press("Simulate element pick");
    await app.waitFor("label:Message to the agent about this element…");
    await app.type("label:Message to the agent about this element…", "Fix button alignment");
    await app.press("text:Attach");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Fix button alignment")));
    expect(app.texts().some((t) => t.includes("button.checkout"))).toBe(true);

    app.dispose();
  });
});
