import { describe, expect, open, test } from "nsh/test";

import type { HostProfile } from "@/contracts";

import {
  canManageSettingsHost,
  resolveInitialSettingsSelection,
  visibleAppSettingsSections,
  visibleHostSettingsSections,
} from "./SettingsShell";

const ownedHost: HostProfile = {
  id: "owned",
  name: "Owned",
  isLocal: true,
  preferredKind: "directTcp",
  endpoints: [],
};

const guestHost: HostProfile = {
  id: "guest",
  name: "Guest",
  isLocal: false,
  preferredKind: "shared",
  sharePermission: "view",
  share: {
    resourceKind: "project",
    resourceKey: "p1",
    displayName: "Proj",
    canSendMessage: false,
    allows: [],
  },
  endpoints: [],
};

const nodeEditHost: HostProfile = {
  id: "node-op",
  name: "NodeOp",
  isLocal: false,
  preferredKind: "shared",
  sharePermission: "edit",
  share: {
    resourceKind: "node",
    resourceKey: "",
    displayName: "NodeOp",
    canSendMessage: true,
    allows: ["*"],
  },
  endpoints: [],
};

describe("settings directory filtering", () => {
  test("filters app sections on mobile and host sections by host ownership/grant", () => {
    const mobileIds = visibleAppSettingsSections({ isDesktop: false }).map((s) => s.id);
    expect(mobileIds).not.toContain("layout");
    expect(mobileIds).not.toContain("shortcuts");
    expect(mobileIds).not.toContain("permissions");
    expect(mobileIds).toContain("general");
    expect(mobileIds).toContain("appearance");

    const desktopIds = visibleAppSettingsSections({ isDesktop: true }).map((s) => s.id);
    expect(desktopIds).toContain("layout");
    expect(desktopIds).toContain("shortcuts");
    expect(desktopIds).toContain("permissions");

    expect(canManageSettingsHost(undefined)).toBe(false);
    expect(canManageSettingsHost(ownedHost)).toBe(true);
    expect(canManageSettingsHost(guestHost)).toBe(false);
    expect(canManageSettingsHost(nodeEditHost)).toBe(true);

    expect(visibleHostSettingsSections(undefined)).toEqual([]);
    expect(visibleHostSettingsSections(guestHost).map((s) => s.id)).toEqual(["host", "connections"]);
    expect(visibleHostSettingsSections(ownedHost).length).toBeGreaterThan(2);
    expect(visibleHostSettingsSections(nodeEditHost).length).toBeGreaterThan(2);

    expect(resolveInitialSettingsSelection("providers", { hosts: [] })).toEqual({
      scope: "app",
      section: "general",
    });
    expect(resolveInitialSettingsSelection("providers", { hosts: [guestHost], host: guestHost })).toEqual({
      scope: "host",
      section: "host",
    });
    expect(resolveInitialSettingsSelection("connections", { hosts: [guestHost], host: guestHost })).toEqual({
      scope: "host",
      section: "connections",
    });
    expect(resolveInitialSettingsSelection("layout", { isDesktop: false })).toEqual({
      scope: "app",
      section: "general",
    });
  });

  test("SettingsNav shows only Add host when empty, and only Overview/Connections for guest hosts", async () => {
    const app = await open("settings-nav.fixture.tsx", {
      width: 960,
      height: 820,
      platform: "linux",
    });
    try {
      await app.waitFor("Providers");

      // Empty hosts: Host group keeps only Add host (no Overview/Providers/Select host).
      await app.press("Mode Empty");
      await app.waitFor("Add host");
      expect(app.texts()).not.toContain("Providers");
      expect(app.texts()).not.toContain("Overview");
      expect(app.texts()).not.toContain("Connections");

      // Guest host: only Overview and Connections remain; disallowed routes fall back to Overview.
      await app.press("Mode Guest");
      await app.waitFor("text:active-section:Overview");
      await app.waitFor("Connections");
      expect(app.texts()).not.toContain("Providers");
      expect(app.texts()).not.toContain("Usage");
      expect(app.texts()).not.toContain("Storage");

      // Full node-level edit grant keeps full Host settings.
      await app.press("Mode NodeOp");
      await app.waitFor("text:active-section:Providers");
      expect(app.texts()).toContain("Storage");
    } finally {
      app.dispose();
    }
  });
});
