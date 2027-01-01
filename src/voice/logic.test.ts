import { describe, expect, test } from "nsh/test";

import { formatElapsed, METER_BARS, pushLevel } from "./logic";

describe("voice meter", () => {
  test("formats elapsed time as MM:SS", () => {
    expect(formatElapsed(0)).toBe("00:00");
    expect(formatElapsed(65_400)).toBe("01:05");
    expect(formatElapsed(3_600_000)).toBe("60:00");
    expect(formatElapsed(-5)).toBe("00:00");
  });

  test("keeps a fixed window of clamped levels", () => {
    const history = pushLevel(pushLevel(undefined, 2), Number.NaN);
    expect(history.length).toBe(METER_BARS);
    expect(history.slice(-2)).toEqual([1, 0]);
  });
});
