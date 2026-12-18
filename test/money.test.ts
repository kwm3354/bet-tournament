import { expect, test } from "vitest";
import { isRate, toUsdCents } from "../src/domain/money.ts";

test.each([
  ["25 USD", 2500, 2, "1", 2500n],
  ["100 EUR at 1.10", 10_000, 2, "1.10", 11_000n],
  ["1000 JPY has no minor units", 1000, 0, "0.0067", 670n],
  ["1.000 KWD has three digits", 1000, 3, "3.25", 325n],
  ["a fraction of a cent is dropped", 1, 2, "1.99", 1n],
  ["no float error: 0.29 at rate 1", 29, 2, "1.00", 29n],
])("%s", (_, amount, decimals, usdRate, cents) => {
  expect(toUsdCents(amount, { decimals, usdRate })).toBe(cents);
});

test("a rate is a positive decimal string", () => {
  expect(["1", "0.0067"].every(isRate)).toBe(true);
  expect([1.1, "0", "-1", "1e5", "", "1,1"].some(isRate)).toBe(false);
});
