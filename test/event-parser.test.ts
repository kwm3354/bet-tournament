import { expect, test } from "vitest";
import { InvalidEvent, parseEvent } from "../src/messaging/event-parser.ts";
import { bet } from "./app.ts";

const now = new Date("2026-12-18T12:00:00Z");
const parse = (settledAt: string) =>
  parseEvent(
    "bet.settled",
    Buffer.from(JSON.stringify(bet("b1", "vasya", 2500, 1, { settledAt }))),
    new Map([["USD", { decimals: 2, usdRate: "1" }]]),
    now,
  );

test("settledAt may be ahead of our clock by five minutes and no more", () => {
  expect(parse("2026-12-18T12:05:00.000Z")).toMatchObject({ type: "bet.settled" });
  expect(() => parse("2026-12-18T12:05:00.001Z")).toThrow(InvalidEvent);
  // The time zone counts: this is 12:00 UTC, not the future.
  expect(parse("2026-12-18T17:00:00+05:00")).toMatchObject({ type: "bet.settled" });
});
