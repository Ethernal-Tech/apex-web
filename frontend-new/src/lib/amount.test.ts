import { describe, expect, it } from "vitest";
import { toFixedFloor } from "@/lib/amount";

describe("toFixedFloor", () => {
  it.each([
    ["0.0045", 8, "0.00450000"],
    ["1.23456789", 6, "1.234567"],
    [0.29, 2, "0.29"],
    [1e-9, 8, "0.00000000"],
    ["3.9", 0, "3"],
  ])("cuts %s to %i decimals", (value, decimals, expected) => {
    expect(toFixedFloor(value, decimals)).toBe(expected);
  });
});
