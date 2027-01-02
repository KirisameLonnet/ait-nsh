import { describe, expect, open, test } from "nsh/test";

import {
  buildQuoteAttachment,
  fenceCode,
  fitsInQuote,
  isQuoteText,
  quoteText,
  quoteTitle,
} from "./selection-quote";
import { formatClockTime } from "./TurnChangesFooter";

const OPEN = { width: 800, height: 600, platform: "linux" } as const;

describe("message clock", () => {
  test("shows the time today, the weekday this week, the date before that", () => {
    const at = (month: number, day: number) => new Date(2026, month, day, 9, 5, 7).getTime();
    const now = new Date(2026, 4, 14, 0, 10).getTime(); // a Thursday
    expect(formatClockTime(new Date(2026, 4, 14, 0, 5).getTime(), now)).toBe("00:05");
    expect(formatClockTime(at(4, 13), now)).toBe("Wednesday 09:05");
    expect(formatClockTime(at(4, 8), now)).toBe("Friday 09:05");
    expect(formatClockTime(at(4, 7), now)).toBe("7 May 2026, 09:05");
    expect(formatClockTime(undefined, now)).toBe("");
  });
});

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
  test("floats: the page below it does not move when it goes", async () => {
    const app = await open("./selection-quote.fixture.tsx", OPEN);
    await app.waitFor("label:Copy selected text");
    const shown = app.layout("text:restore")!.y;
    await app.press("label:Copy selected text");
    await app.waitFor("Copied selection");
    expect(app.texts()).not.toContain("Quote");
    expect(app.layout("text:restore")!.y).toBe(shown);
    app.dispose();
  });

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
