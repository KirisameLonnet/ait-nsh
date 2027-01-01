import { describe, expect, test } from "nsh/test";

import { pickThinking, shortModelName } from "./logic";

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
