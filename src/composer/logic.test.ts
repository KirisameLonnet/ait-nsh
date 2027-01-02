import { describe, expect, test } from "nsh/test";

import { pickThinking, resolveComposerToolbarLayout, shortModelName } from "./logic";

describe("model picking", () => {
  test("shortens the model name for the composer row", () => {
    expect(shortModelName("Claude Sonnet 4.6")).toBe("Sonnet 4.6");
    expect(shortModelName("Gemini Pro (preview)")).toBe("Gemini Pro");
  });

  test("keeps the thinking level the next model also has", () => {
    const model = {
      id: "m",
      providerId: "p",
      label: "M",
      thinkingOptions: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
    };
    expect(pickThinking(model, "high")).toBe("high");
    expect(pickThinking(model, "max")).toBe("low");
    expect(pickThinking({ ...model, thinkingOptions: [] }, "high")).toBeUndefined();
  });
});

describe("composer toolbar responsive tiers", () => {
  test("collapses labels to icons and then folds secondary controls into popover as width shrinks", () => {
    expect(resolveComposerToolbarLayout(600)).toMatchObject({
      tier: "full",
      showModeLabel: true,
      showModelLabel: true,
      showThinkingLabel: true,
      showSeparateMode: true,
    });
    expect(resolveComposerToolbarLayout(420)).toMatchObject({
      tier: "compact-mode",
      showModeLabel: false,
      showModelLabel: true,
      showSeparateMode: true,
    });
    expect(resolveComposerToolbarLayout(300)).toMatchObject({
      tier: "icons-only",
      showModeLabel: false,
      showModeChevron: false,
      showModelLabel: false,
      showThinkingLabel: false,
      showSeparateMode: true,
      showContextRing: true,
    });
    expect(resolveComposerToolbarLayout(200)).toMatchObject({
      tier: "overflow",
      showSeparateMode: false,
      showContextRing: false,
      showDictate: false,
    });
  });
});
