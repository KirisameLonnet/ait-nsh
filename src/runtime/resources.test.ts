// A read that did not settle is asked again, on a clock the test turns by hand.

import { describe, expect, test } from "nsh/test";

import { createResources, type Later } from "./resources";

const settled = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

function clock() {
  const waiting = new Map<() => void, number>();
  const later: Later = (milliseconds, run) => {
    waiting.set(run, milliseconds);
    return () => waiting.delete(run);
  };
  const turn = async () => {
    const due = [...waiting];
    waiting.clear();
    for (const [run] of due) run();
    await settled();
  };
  return { later, turn, delays: () => [...waiting.values()] };
}

describe("resources", () => {
  test("a failed read is tried again 3 times and then left", async () => {
    const { later, turn, delays } = clock();
    let loads = 0;
    const read = createResources(() => true, later).entry(
      "s",
      "providers",
      "",
      async () => {
        loads += 1;
        throw new Error("probe timed out");
      },
      { retry: true },
    );
    await settled();
    for (const delay of [1_000, 2_000, 4_000]) {
      expect(delays()).toEqual([delay]);
      await turn();
    }
    expect(delays()).toEqual([]);
    expect(loads).toBe(4);
    expect(read.state().status).toBe("error");
  });

  test("an answer that is still loading is asked again until it is not", async () => {
    const { later, turn, delays } = clock();
    const answers = ["loading", "ready"];
    const read = createResources(() => true, later).entry("s", "providers", "", async () => answers.shift() ?? "", {
      pollWhile: (value) => value === "loading",
    });
    await settled();
    expect(delays()).toEqual([1_000]);
    await turn();
    expect(read.value()).toBe("ready");
    expect(delays()).toEqual([]);
  });

  test("other reads fail once", async () => {
    const { later, delays } = clock();
    createResources(() => true, later).entry("s", "config", "", async () => {
      throw new Error("no");
    });
    await settled();
    expect(delays()).toEqual([]);
  });
});
