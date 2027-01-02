import { expect, open, test } from "nsh/test";

const draft = (app: Awaited<ReturnType<typeof open>>) =>
  JSON.parse(app.texts("id:draft-json").join("")) as {
    modeId?: string;
    thinkingOptionId?: string;
    featureValues?: Record<string, unknown>;
  };

for (const [width, height, colorScheme] of [[380, 560, "dark"], [380, 560, "light"], [900, 600, "dark"], [900, 600, "light"]] as const) {
  test(`workflow, permissions and long provider options remain independent at ${width}pt in ${colorScheme}`, async () => {
    const app = await open("./agent-options.fixture.tsx", {
      width, height, colorScheme, fontScale: 21 / 13, platform: "linux",
    });
    const visible = async (selector: string) => {
      await app.waitUntil(() => {
        const box = app.layout(selector);
        return box != null && !box.hidden && box.width > 0 && box.height > 0 && box.x >= 0 && box.y >= 0 &&
          box.x + box.width <= width + 1 && box.y + box.height <= height + 1;
      });
      const box = app.layout(selector);
      expect(box).not.toBeNull();
      expect(box!.hidden).toBe(false);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      expect(box!.y + box!.height).toBeLessThanOrEqual(height + 1);
    };
    const inside = (child: string, parent: string) => {
      const inner = app.layout(child)!;
      const outer = app.layout(parent)!;
      expect(inner.x).toBeGreaterThanOrEqual(outer.x - 1);
      expect(inner.y).toBeGreaterThanOrEqual(outer.y - 1);
      expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 1);
      expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height + 1);
    };
    const toolbar = async (modelName: string) => {
      const selectors = ["label:Attach", "id:agent-options-trigger", `label:${modelName} xhigh`, "label:Send"];
      for (const selector of ["label:Message", "id:agent-current-model", "id:agent-current-thinking", ...selectors]) {
        await visible(selector);
      }
      const boxes = selectors.map((selector) => app.layout(selector)!);
      for (let i = 1; i < boxes.length; i++) {
        expect(boxes[i - 1]!.x + boxes[i - 1]!.width).toBeLessThanOrEqual(boxes[i]!.x + 1);
        const previousCenter = boxes[i - 1]!.y + boxes[i - 1]!.height / 2;
        const currentCenter = boxes[i]!.y + boxes[i]!.height / 2;
        expect(Math.abs(previousCenter - currentCenter)).toBeLessThanOrEqual(1);
      }
      const input = app.layout("label:Message")!;
      expect(input.y + input.height).toBeLessThanOrEqual(Math.min(...boxes.map((box) => box.y)) + 1);
      inside("id:agent-current-model", `label:${modelName} xhigh`);
      inside("id:agent-current-thinking", `label:${modelName} xhigh`);
      const name = app.layout("id:agent-current-model")!;
      const thinking = app.layout("id:agent-current-thinking")!;
      expect(name.y + name.height).toBeLessThanOrEqual(thinking.y + 1);
      expect(app.spanStyle(`label:${modelName} xhigh >> text:${modelName}`).fontSize).toBe(
        app.spanStyle(`label:${modelName} xhigh >> text:xhigh`).fontSize,
      );
      console.log(JSON.stringify({ width, modelName, input: app.layout("label:Message"), controls: boxes, name, thinking }));
    };
    try {
      if (width < 600) {
        await visible("id:agent-current-model");
        expect(app.texts("id:agent-current-model")).toEqual(["GPT-6.3-Astra"]);
        await toolbar("GPT-6.3-Astra");
      }
      await app.press("id:agent-options-trigger");
      await visible("id:agent-options-panel");
      const modeStyle = app.spanStyle("id:agent-mode-option-auto >> text:Auto");
      const modePadding = app.layout("id:agent-mode-option-auto >> text:Auto")!.y - app.layout("id:agent-mode-option-auto")!.y;
      const unselectedBackground = app.viewStyle("id:agent-feature-plan_mode")?.backgroundColor;
      await app.press("id:agent-feature-plan_mode");
      await app.hover("id:agent-options-trigger");
      expect(app.viewStyle("id:agent-feature-plan_mode")?.backgroundColor).toBe(unselectedBackground);
      expect(draft(app).featureValues?.plan_mode).toBe(true);
      expect(draft(app).modeId).toBe("auto");
      await visible("text:Allow actions without approval. Commands can change files and access the network.");
      await app.press("id:agent-mode-option-read-only");
      expect(draft(app).modeId).toBe("read-only");
      expect(draft(app).featureValues?.plan_mode).toBe(true);
      await app.press("id:agent-options-trigger");
      await app.press("id:agent-provider-options");
      await app.scroll("id:agent-options-panel", 4000);
      await visible("id:agent-feature-feature-6");
      await app.press("id:agent-feature-feature-6");
      expect(draft(app).featureValues?.["feature-6"]).toBe(true);
      await app.press("text:Response profile");
      const last = "text:Extended response format 2027-01-01 profile 23";
      const lastBefore = app.layout(last)!;
      await app.scroll("text:Extended response format 2027-01-01 profile 0", 4000);
      await visible(last);
      const lastAfter = app.layout(last)!;
      expect(lastAfter.y).toBeLessThan(lastBefore.y);
      expect(app.spanStyle(last).fontSize).toBe(modeStyle.fontSize);
      inside(last, "id:agent-feature-page");
      inside(last, "id:agent-feature-options-scroll");
      inside(last, "id:agent-options-panel");
      const optionViewport = app.layout("id:agent-feature-options-scroll");
      const optionPanel = app.layout("id:agent-options-panel");
      await app.press(last);
      expect(draft(app).featureValues?.["response-profile"]).toBe("model-23");
      await app.scroll("id:agent-options-panel", 4000);
      await visible(last);
      await app.scroll("id:agent-options-panel", -4000);
      await app.press("label:Back from provider options");
      expect(app.accessibility("id:agent-feature-plan_mode")?.checked).toBe("true");
      expect(app.accessibility("id:agent-mode-option-read-only")?.checked).toBe("true");
      await app.keyboard.press("escape");
      await app.press("label:GPT-6.3-Astra xhigh");
      if (width < 600) {
        await app.press("id:agent-controls-model");
        await app.press("id:model-provider-codex");
        expect(app.shows("text:Model settings")).toBe(false);
        expect(app.shows("text:Select model")).toBe(false);
      }
      const modelId = "gpt-6.3-astra-extended-coding-2027-01-01-preview-0127";
      expect(app.texts(`id:model-row-codex-${modelId}`)).toEqual([
        "GPT-6.3-Astra Extended Coding · 2027-01-01-preview-0127",
      ]);
      await visible(`id:model-identity-codex-${modelId}`);
      inside(`id:model-identity-codex-${modelId}`, `id:model-row-codex-${modelId}`);
      const modelStyle = app.spanStyle("text:GPT-6.3-Astra Extended Coding · 2027-01-01-preview-0127");
      expect(modelStyle.fontSize).toBe(modeStyle.fontSize);
      expect(modelStyle.color).toBe(modeStyle.color);
      expect(modelStyle.fontWeight).toBe(modeStyle.fontWeight);
      const modelPadding = app.layout(`id:model-identity-codex-${modelId}`)!.y - app.layout(`id:model-row-codex-${modelId}`)!.y;
      expect(Math.abs(modelPadding - modePadding)).toBeLessThanOrEqual(1);
      console.log(JSON.stringify({ width, colorScheme, modeStyle, modelStyle, modePadding, modelPadding, optionBefore: lastBefore, optionAfter: lastAfter, optionViewport, optionPanel }));
      if (width < 600) inside(`id:model-row-codex-${modelId}`, "id:agent-controls-model-browser-sheet");
      await app.press(`id:model-row-codex-${modelId}`);
      await app.keyboard.press("escape");
      if (width < 600) {
        await visible("id:agent-current-model");
        expect(app.texts("id:agent-current-model")).toEqual([
          "GPT-6.3-Astra Extended Coding",
        ]);
        await toolbar("GPT-6.3-Astra Extended Coding");
      }
      await app.press("text:Use Claude");
      await app.waitFor("label:Mode: Accept Edits");
      await app.press("id:agent-options-trigger");
      expect(app.shows("id:agent-feature-plan_mode")).toBe(false);
      expect(app.count("text:Plan")).toBe(1);
      await visible("text:Actions can run without approval.");
      await app.press("id:agent-mode-option-plan");
      expect(draft(app).modeId).toBe("plan");
      expect(draft(app).featureValues?.plan_mode).toBeUndefined();
    } finally {
      app.dispose();
    }
  });
}
