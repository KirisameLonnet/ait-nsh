import { describe, expect, test } from "nsh/test";

import {
  deriveIdentityColorName,
  MAX_PROJECT_ICON_BYTES,
  projectIconRadius,
  projectMonogram,
  sanitizeProjectIconDataUri,
  validateProjectIconPayload,
} from "@/ui/project-icon";

import { ProjectIconCache, type ProjectIconCacheStorage } from "./project-icon-cache";

// 1x1 transparent PNG
const VALID_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

class MemoryStorage implements ProjectIconCacheStorage {
  readonly data = new Map<string, string>();
  async getItem(key: string): Promise<string | null> {
    return this.data.get(key) ?? null;
  }
  async setItem(key: string, value: string): Promise<void> {
    this.data.set(key, value);
  }
}

describe("project icon helpers & format validation", () => {
  test("validates raster and safe SVG icons and rejects ICO, invalid SVG, invalid base64, and >512 KiB payloads", () => {
    expect(validateProjectIconPayload({ mimeType: "image/png", data: VALID_PNG_BASE64 })).toBe(
      `data:image/png;base64,${VALID_PNG_BASE64}`,
    );
    expect(validateProjectIconPayload({ mimeType: "IMAGE/WEBP; charset=binary", data: VALID_PNG_BASE64 })).toBe(
      `data:image/webp;base64,${VALID_PNG_BASE64}`,
    );
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4"/></svg>';
    expect(validateProjectIconPayload({ mimeType: "image/svg+xml", data: btoa(svg) })).toBe(
      `data:image/svg+xml,${encodeURIComponent(svg)}`,
    );
    expect(validateProjectIconPayload({ mimeType: "image/svg+xml", data: btoa("not markup") })).toBe(null);
    expect(
      validateProjectIconPayload({ mimeType: "image/svg+xml", data: btoa("<svg><script>alert(1)</script></svg>") }),
    ).toBe(null);
    expect(validateProjectIconPayload({ mimeType: "image/x-icon", data: VALID_PNG_BASE64 })).toBe(null);
    expect(validateProjectIconPayload({ mimeType: "image/vnd.microsoft.icon", data: VALID_PNG_BASE64 })).toBe(null);
    expect(validateProjectIconPayload({ mimeType: "image/png", data: "not!valid!base64" })).toBe(null);
    expect(validateProjectIconPayload({ mimeType: "image/png", data: "" })).toBe(null);

    // Oversized (> 512 KiB decoded)
    const oversizedBase64 = "A".repeat(Math.ceil(((MAX_PROJECT_ICON_BYTES + 3) / 3)) * 4);
    expect(validateProjectIconPayload({ mimeType: "image/png", data: oversizedBase64 })).toBe(null);
    expect(sanitizeProjectIconDataUri(`data:image/svg+xml;base64,${btoa(svg)}`)).toBe(
      `data:image/svg+xml,${encodeURIComponent(svg)}`,
    );
    expect(sanitizeProjectIconDataUri(`data:image/svg+xml,${encodeURIComponent(svg)}`)).toBe(
      `data:image/svg+xml,${encodeURIComponent(svg)}`,
    );
    expect(sanitizeProjectIconDataUri(`data:image/png;base64,${VALID_PNG_BASE64}`)).toBe(
      `data:image/png;base64,${VALID_PNG_BASE64}`,
    );
  });

  test("derives deterministic upstream monograms, colors, and corner radius", () => {
    expect(projectMonogram("billing-api")).toBe("BA");
    expect(projectMonogram("storefront")).toBe("ST");
    expect(projectMonogram("storefront-9ptnzU")).toBe("ST");
    expect(projectMonogram("org/ait-nsh")).toBe("AN");
    expect(projectMonogram("项目仓库")).toBe("项");
    expect(projectIconRadius(16)).toBe(4);
    expect(projectIconRadius(24)).toBe(6);
    expect(projectIconRadius(40)).toBe(10);
    expect(deriveIdentityColorName("host-a:proj-1")).toBe(deriveIdentityColorName("host-a:proj-1"));
  });
});

describe("ProjectIconCache", () => {
  test("caches successful fetch in memory and persistent storage, and restores on restart", async () => {
    const storage = new MemoryStorage();
    const cache = new ProjectIconCache(storage);
    cache.setHosts(["host-a"]);

    let calls = 0;
    const target = { serverId: "host-a", projectId: "p1", iconRevision: "rev-1" };
    const fetchIcon = async () => {
      calls++;
      return { mimeType: "image/png", data: VALID_PNG_BASE64 };
    };

    const first = await cache.load(target, fetchIcon);
    const second = await cache.load(target, fetchIcon);
    expect(first).toBe(`data:image/png;base64,${VALID_PNG_BASE64}`);
    expect(second).toBe(first);
    expect(calls).toBe(1);

    await cache.flush();

    const restored = new ProjectIconCache(storage);
    restored.setHosts(["host-a"]);
    await restored.restore();
    const third = await restored.load(target, fetchIcon);
    expect(third).toBe(first);
    expect(calls).toBe(1);
  });

  test("caches negative (null) icon result per revision and refetches when revision advances", async () => {
    const storage = new MemoryStorage();
    const cache = new ProjectIconCache(storage);
    cache.setHosts(["host-a"]);

    let calls = 0;
    const fetchNone = async () => {
      calls++;
      return null;
    };

    expect(await cache.load({ serverId: "host-a", projectId: "p1", iconRevision: "rev-1" }, fetchNone)).toBe(null);
    expect(await cache.load({ serverId: "host-a", projectId: "p1", iconRevision: "rev-1" }, fetchNone)).toBe(null);
    expect(calls).toBe(1);

    const next = await cache.load(
      { serverId: "host-a", projectId: "p1", iconRevision: "rev-2" },
      async () => {
        calls++;
        return { mimeType: "image/png", data: VALID_PNG_BASE64 };
      },
    );
    expect(next).toBe(`data:image/png;base64,${VALID_PNG_BASE64}`);
    expect(calls).toBe(2);
  });

  test("does not poison cache on fetch error and caches valid SVG icons", async () => {
    const cache = new ProjectIconCache(new MemoryStorage());
    const target = { serverId: "host-a", projectId: "p1", iconRevision: "rev-1" };

    let attempt = 0;
    const failOnce = async () => {
      attempt++;
      if (attempt === 1) throw new Error("host offline");
      return { mimeType: "image/png", data: VALID_PNG_BASE64 };
    };

    expect(await cache.load(target, failOnce)).toBe(null);
    expect(await cache.load(target, failOnce)).toBe(`data:image/png;base64,${VALID_PNG_BASE64}`);
    expect(attempt).toBe(2);

    // Valid SVG repository icon (e.g. assets/brand/logo.svg) normalizes to an Image-decodable SVG data URI.
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"></svg>';
    const svgResult = await cache.load(
      { serverId: "host-a", projectId: "p-svg", iconRevision: "rev-svg" },
      async () => ({ mimeType: "image/svg+xml", data: btoa(svg) }),
    );
    expect(svgResult).toBe(`data:image/svg+xml,${encodeURIComponent(svg)}`);
  });

  test("isolates multi-host projects, prunes removed hosts, and supports invalidation", async () => {
    const storage = new MemoryStorage();
    const cache = new ProjectIconCache(storage);
    cache.setHosts(["host-a", "host-b"]);

    const seen: string[] = [];
    const fetchFor = async (serverId: string, projectId: string) => {
      seen.push(`${serverId}:${projectId}`);
      return { mimeType: "image/png", data: VALID_PNG_BASE64 };
    };

    await cache.load({ serverId: "host-a", projectId: "shared-id", iconRevision: "r1" }, fetchFor);
    await cache.load({ serverId: "host-b", projectId: "shared-id", iconRevision: "r1" }, fetchFor);
    expect(seen).toEqual(["host-a:shared-id", "host-b:shared-id"]);

    cache.invalidateProject("host-a", "shared-id");
    await cache.load({ serverId: "host-a", projectId: "shared-id", iconRevision: "r1" }, fetchFor);
    expect(seen).toEqual(["host-a:shared-id", "host-b:shared-id", "host-a:shared-id"]);

    cache.setHosts(["host-a"]);
    expect(cache.read({ serverId: "host-b", projectId: "shared-id", revision: "r1" }).hit).toBe(false);
    expect(cache.read({ serverId: "host-a", projectId: "shared-id", revision: "r1" }).hit).toBe(true);
  });
});
