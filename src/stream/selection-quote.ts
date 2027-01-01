// Pure helpers for quoting selected conversation text / code into the composer.
// Mirrors upstream `vendor/ait/apps/mobile/src/chat-quote/{text,attachment}.ts`.

import type { ComposerAttachment } from "@/contracts";

const OPENING_TAG = "<quoted-text>";
const CLOSING_TAG = "</quoted-text>";
/** Leaves headroom below the host's 128 KiB per-attachment JSON limit. */
const MAX_QUOTE_JSON_BYTES = 120 * 1024;
const MAX_TITLE_CHARACTERS = 80;

function wellFormed(text: string): string {
  return text.replace(/[\uD800-\uDFFF]/gu, "\uFFFD");
}

/** Wraps a passage as `<quoted-text>…</quoted-text>` matching upstream protocol expectations. */
export function quoteText(passage: string): string {
  const body = wellFormed(passage)
    .replace(/\r\n?/g, "\n")
    .replace(/^(?:[ \t]*\n)+|\s+$/g, "");
  return body ? `${OPENING_TAG}\n${body}\n${CLOSING_TAG}` : "";
}

/** Whether a string is already wrapped as a quoted-text block. */
export function isQuoteText(text: string): boolean {
  return text.startsWith(`${OPENING_TAG}\n`) && text.endsWith(`\n${CLOSING_TAG}`);
}

/** Whether the passage fits inside a single quote attachment. */
export function fitsInQuote(passage: string): boolean {
  return new TextEncoder().encode(JSON.stringify(passage)).length <= MAX_QUOTE_JSON_BYTES;
}

/** First non-empty line, truncated to 80 Unicode code points without splitting emoji. */
export function quoteTitle(preview: string): string {
  const line =
    wellFormed(preview)
      .split(/\r\n?|\n/)
      .map((candidate) => candidate.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  const chars = Array.from(line);
  return chars.length > MAX_TITLE_CHARACTERS
    ? `${chars.slice(0, MAX_TITLE_CHARACTERS - 1).join("").trimEnd()}…`
    : line;
}

/** Wraps code in a Markdown fence longer than any run of backticks inside the code. */
export function fenceCode(code: string, language?: string | null): string {
  const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  const trimmed = language?.trim() ?? "";
  const info = trimmed.includes("`") ? "" : trimmed;
  return `${fence}${info}\n${code}\n${fence}`;
}

/** Builds a `ComposerAttachment` of kind `"quote"` or `null` when empty. */
export function buildQuoteAttachment(
  passage: string,
  preview?: string,
): Extract<ComposerAttachment, { kind: "quote" }> | null {
  const text = quoteText(passage);
  if (!text) return null;
  const sourceLabel = quoteTitle(preview ?? passage) || quoteTitle(passage) || "Quote";
  return {
    id: `quote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    kind: "quote",
    sourceLabel,
    text,
  };
}
