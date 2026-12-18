import type { BetEvent } from "../domain/bet.ts";
import type { Currency } from "../domain/money.ts";

/** The event can never be processed as it is. It goes to the dead letter queue. */
export class InvalidEvent extends Error {}

const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;

/** Returns null for a date that does not exist: JavaScript would turn 30 February into 2 March. */
function parseTime(value: unknown): Date | null {
  if (typeof value !== "string" || !ISO_TIME.test(value)) return null;
  const written = value.slice(0, 19);
  const read = new Date(`${written}Z`);
  if (Number.isNaN(read.getTime()) || read.toISOString().slice(0, 19) !== written) return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time;
}

/** Visible ASCII: a player id must fit into the X-Player-Id header unchanged. */
const ID = /^[\x21-\x7e]{1,200}$/;

/**
 * A settled bet is a fact of the past. Clocks of two systems differ a little, so this much is allowed.
 * More is an error of the sender, such as a wrong time zone or year.
 */
const CLOCK_TOLERANCE_MS = 5 * 60_000;

/** `type` is the AMQP message property of that name, `body` is the JSON from the task. */
export function parseEvent(
  type: unknown,
  body: Buffer,
  currencies: Map<string, Currency>,
  now: Date,
): BetEvent {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(body.toString("utf8"));
  } catch {
    throw new InvalidEvent("body is not JSON");
  }
  if (typeof raw !== "object" || raw === null) throw new InvalidEvent("body is not an object");

  const id = (name: string): string => {
    const value = raw[name];
    if (typeof value !== "string" || !ID.test(value)) {
      throw new InvalidEvent(`${name} must be 1 to 200 visible ASCII characters without spaces`);
    }
    return value;
  };
  const amount = (name: string): number => {
    const value = raw[name];
    if (!Number.isSafeInteger(value) || (value as number) < 0) {
      throw new InvalidEvent(`${name} must be a whole number of minor units, 0 or more`);
    }
    return value as number;
  };

  if (type === "bet.rollback") return { type, betId: id("betId") };
  if (type !== "bet.settled") throw new InvalidEvent(`unknown event type ${String(type)}`);

  const currency = raw.currency;
  if (typeof currency !== "string" || !currencies.has(currency)) {
    throw new InvalidEvent(`no rate for currency ${String(currency)}`);
  }
  const settledAt = parseTime(raw.settledAt);
  if (!settledAt) throw new InvalidEvent("settledAt must be an existing ISO 8601 time with a time zone");
  if (settledAt.getTime() > now.getTime() + CLOCK_TOLERANCE_MS) {
    throw new InvalidEvent(`settledAt is in the future, our time is ${now.toISOString()}`);
  }
  return {
    type,
    bet: {
      betId: id("betId"),
      playerId: id("playerId"),
      currency,
      stake: amount("stake"),
      winAmount: amount("winAmount"),
      settledAt,
    },
  };
}
