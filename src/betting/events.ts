import type { Currency } from "../money.ts";

export interface BetSettled {
  type: "bet.settled";
  betId: string;
  playerId: string;
  currency: string;
  /** Minor units of the currency: 10.70 USD is 1070. */
  stake: number;
  /** The whole payout in minor units. 0 for a lost bet. */
  winAmount: number;
  settledAt: Date;
}

export interface BetRollback {
  type: "bet.rollback";
  betId: string;
}

export type BetEvent = BetSettled | BetRollback;

/** The event can never be processed as it is. It goes to the dead letter queue. */
export class InvalidEvent extends Error {}

const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;

/** `type` is the AMQP message property of that name, `body` is the JSON from the task. */
export function parseEvent(type: unknown, body: Buffer, currencies: Map<string, Currency>): BetEvent {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(body.toString("utf8"));
  } catch {
    throw new InvalidEvent("body is not JSON");
  }
  if (typeof raw !== "object" || raw === null) throw new InvalidEvent("body is not an object");

  const id = (name: string): string => {
    const value = raw[name];
    if (typeof value !== "string" || value.trim() === "" || value.length > 200 || value.includes("\0")) {
      throw new InvalidEvent(`${name} must be a string of 1 to 200 characters`);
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
  const settledAt = new Date(
    typeof raw.settledAt === "string" && ISO_TIME.test(raw.settledAt) ? raw.settledAt : Number.NaN,
  );
  if (Number.isNaN(settledAt.getTime())) {
    throw new InvalidEvent("settledAt must be an ISO 8601 time with a time zone");
  }
  return {
    type,
    betId: id("betId"),
    playerId: id("playerId"),
    currency,
    stake: amount("stake"),
    winAmount: amount("winAmount"),
    settledAt,
  };
}
