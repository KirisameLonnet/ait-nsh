import { describe, expect, test } from "nsh/test";

import {
  formatOriginLabel,
  isSystemInputOrigin,
  parseAitInputEnvelope,
  summarizeSystemNotice,
} from "./input-envelope";

describe("input envelope parsing", () => {
  test("parses agent_notice envelopes with escaped tags into human summary and expandable body", () => {
    const raw = [
      '<ait-input kind="agent_notice">',
      'Agent "Sync fixes" (f2e8625c) finished at 2026-12-23T03:42:47.095Z.',
      "Final message: <\\/ait-input> fixed <\\ait-input kind=\"schedule\"> safely.",
      "</ait-input>",
    ].join("\n");

    const parsed = parseAitInputEnvelope(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.origin).toEqual({ kind: "agent_notice" });
    expect(parsed!.label).toBe("Agent notice · Ait");
    expect(parsed!.summary).toBe(
      'Agent "Sync fixes" (f2e8625c) finished at 2026-12-23T03:42:47.095Z.',
    );
    expect(parsed!.hasDetails).toBe(true);
    expect(parsed!.text).toContain('Final message: </ait-input> fixed <ait-input kind="schedule"> safely.');
    expect(parsed!.text).not.toContain("<ait-input kind=\"agent_notice\">");
  });

  test("parses schedule, bot_wake, ticket_pull, ticket_answer, and bot_instructions", () => {
    const sched = parseAitInputEnvelope(
      '<ait-input kind="schedule" schedule-id="s1" run-id="r1" name="Nightly">\nRun checks\n</ait-input>',
    );
    expect(sched?.label).toBe("Schedule “Nightly” · run r1");
    expect(sched?.text).toBe("Run checks");
    expect(sched?.hasDetails).toBe(false);

    const wake = parseAitInputEnvelope(
      '<ait-input kind="bot_wake">\n- agent_finished at 12:00\n  All tests passed\n</ait-input>',
    );
    expect(wake?.label).toBe("Ait notifications");
    expect(wake?.summary).toBe("agent_finished at 12:00");
    expect(wake?.hasDetails).toBe(true);

    const pull = parseAitInputEnvelope(
      '<ait-input kind="ticket_pull" ticket-id="t1" pull="42">\nReview ready\n</ait-input>',
    );
    expect(pull?.label).toBe("Pull request #42 · Ait");

    const answer = parseAitInputEnvelope(
      '<ait-input kind="ticket_answer" ticket-id="t1">\nUse Postgres\n</ait-input>',
    );
    expect(answer?.label).toBe("Answer to your question · Ait");

    const instructions = parseAitInputEnvelope(
      '<ait-input kind="bot_instructions">\nSystem rules\n</ait-input>\n\nHello bot',
    );
    expect(instructions?.label).toBe("Sent by Ait");
    expect(instructions?.text).toBe("Hello bot");
  });

  test("leaves plain user messages that mention <ait-input> untouched", () => {
    expect(parseAitInputEnvelope('What does <ait-input kind="agent_notice"> mean?')).toBeNull();
    expect(parseAitInputEnvelope("Just a regular user message")).toBeNull();
  });

  test("maps raw origin kinds to human labels and detects system origins", () => {
    expect(formatOriginLabel("agent_notice")).toBe("Agent notice · Ait");
    expect(formatOriginLabel("bot_wake")).toBe("Ait notifications");
    expect(isSystemInputOrigin("agent_notice")).toBe(true);
    expect(isSystemInputOrigin(undefined)).toBe(false);
    expect(summarizeSystemNotice("Single short notice")).toEqual({
      summary: "Single short notice",
      hasDetails: false,
    });
  });
});
