import { describe, expect, test } from "nsh/test";

import { buildGithubAppSetup, createGithubChannelDraft, restorePem, validGithubPrivateKey } from "./channels/github-model";
import { qrMatrix } from "./channels/qr";
import { fetchHistory } from "./history";
import { applyBotPermissionLevel, botPermissionLevel, defaultBotPermissions } from "./permissions";
import { countOpenTickets, orderTickets, ticketStatusLabel } from "./tickets";
import type { BotTurn } from "./types";
import { visibleBotMessages } from "./wake";

const turn = (id: string, sequence: number, status: BotTurn["status"]): BotTurn => ({
  id,
  conversationId: "c",
  messageId: id,
  sequence,
  generation: 0,
  text: id,
  reply: null,
  status,
  error: null,
  createdAt: "",
});

describe("bot models", () => {
  test("preset levels round-trip and keep what the host does not group", () => {
    const support = { manageScope: true };
    expect(botPermissionLevel(defaultBotPermissions(support), support)).toBe("assistant");
    const manager = applyBotPermissionLevel(defaultBotPermissions(support), "manager", support);
    expect(botPermissionLevel(manager, support)).toBe("manager");
    expect(botPermissionLevel({ groups: ["observe", "terminals"], modes: {} })).toBe("custom");
  });

  test("history reads pending turns again and only new inputs", async () => {
    const asked: number[] = [];
    const turns = await fetchHistory(
      {
        turn: async (_, id) => turn(id, 1, "completed"),
        history: async (_, __, after) => {
          asked.push(after);
          return { turns: [turn("b", 2, "completed")], nextSequence: null };
        },
      },
      "s/w",
      "c",
      [turn("a", 1, "running")],
    );
    expect(asked).toEqual([1]);
    expect(turns.map((one) => `${one.id}:${one.status}`)).toEqual(["a:completed", "b:completed"]);
  });

  test("the silent reply of a wake turn stays hidden, also while it streams", () => {
    const woke = { ...turn("w", 1, "running"), wake: { notifications: [] } };
    const reply = (text: string) => ({ ...woke, messages: [{ id: "m", text, status: "streaming" as const }] });
    expect(visibleBotMessages(reply("NO_"), true)).toEqual([]);
    expect(visibleBotMessages(reply("NO_REPLY"), false)).toEqual([]);
    expect(visibleBotMessages(reply("Done"), true).length).toBe(1);
  });

  test("tasks waiting on the user come first", () => {
    const tickets = [{ status: "done" }, { status: "open" }, { status: "waiting" }];
    expect(orderTickets(tickets).map((one) => one.status)).toEqual(["waiting", "open", "done"]);
    expect(countOpenTickets(tickets)).toEqual({ open: 2, waiting: 1 });
    expect(ticketStatusLabel("later")).toBe("Other status");
  });

  test("a GitHub draft is validated and a flattened PEM is restored", () => {
    const draft = createGithubChannelDraft({ channelId: "c", repositoryKey: "k" });
    expect(buildGithubAppSetup(draft, "", false).error).toBe("clientId");
    const pem = "-----BEGIN RSA PRIVATE KEY----- QUJD REVG -----END RSA PRIVATE KEY-----";
    expect(validGithubPrivateKey(restorePem(pem))).toBe(true);
  });

  test("the QR encoder matches qrencode -l M", () => {
    const rows = qrMatrix("HELLO", 3).map((row) => row.map(Number).join(""));
    expect(rows.length).toBe(21);
    expect(rows[0]).toBe("111111101001001111111");
    expect(rows[10]).toBe("100010100101000000011");
  });
});
