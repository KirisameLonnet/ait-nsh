import { describe, expect, open, test } from "nsh/test";

import {
  buildQuoteAttachment,
  fenceCode,
  fitsInQuote,
  isQuoteText,
  quoteText,
  quoteTitle,
} from "./selection-quote";

const OPEN = { width: 800, height: 600, platform: "linux" } as const;

describe("selection quote helpers", () => {
  test("wraps quoted text, normalizes line endings, and rejects empty text", () => {
    expect(quoteText("   \n\t ")).toBe("");
    const wrapped = quoteText("  \r\n  indented\r\nline 2  \n\n");
    expect(wrapped).toBe("<quoted-text>\n  indented\nline 2\n</quoted-text>");
    expect(isQuoteText(wrapped)).toBe(true);
    expect(isQuoteText("plain text")).toBe(false);
  });

  test("truncates titles safely and respects JSON byte limit", () => {
    const long = `  ${"🚀".repeat(90)}\nsecond line`;
    const title = quoteTitle(long);
    expect(Array.from(title).length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);

    expect(fitsInQuote("short")).toBe(true);
    expect(fitsInQuote("x".repeat(130 * 1024))).toBe(false);
  });

  test("fences code longer than any inner backtick run", () => {
    expect(fenceCode("const x = 1;", "ts")).toBe("```ts\nconst x = 1;\n```");
    expect(fenceCode("```\ninner\n```", "md")).toBe("````md\n```\ninner\n```\n````");
    expect(fenceCode("echo hi", "bad`lang")).toBe("```\necho hi\n```");
  });

  test("builds quote ComposerAttachment", () => {
    expect(buildQuoteAttachment("")).toBeNull();
    const att = buildQuoteAttachment("hello world\nline 2", "hello world");
    expect(att).toMatchObject({
      kind: "quote",
      sourceLabel: "hello world",
      text: "<quoted-text>\nhello world\nline 2\n</quoted-text>",
    });
  });
});

describe("SelectionActionBar", () => {
  test("quotes selected text and copies to clipboard", async () => {
    const app = await open("./selection-quote.fixture.tsx", OPEN);
    await app.waitFor("Quote");
    expect(app.texts()).toContain("Copy");

    await app.press("label:Quote selected text");
    await app.waitFor("text:quoted:Selected snippet");

    await app.press("restore");
    await app.waitFor("label:Copy selected text");
    await app.press("label:Copy selected text");
    await app.waitFor("Copied selection");
    app.dispose();
  });
});
