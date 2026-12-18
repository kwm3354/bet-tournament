import type { Bet } from "./bet.ts";
import { type Currency, toUsdCents } from "./money.ts";

export interface Tournament {
  /** A bet counts when startsAt <= settledAt < endsAt. */
  startsAt: Date;
  endsAt: Date;
  currencies: Map<string, Currency>;
}

/** A bet with what it is worth in the tournament. Fixed once and never recalculated. */
export interface ScoredBet extends Bet {
  usdCents: bigint;
  inTournament: boolean;
}

/** The total of a participant. */
export interface Score {
  usdCents: bigint;
  /** null when the player has not won anything. */
  lastWinAt: Date | null;
}

export function scoreBet(bet: Bet, { startsAt, endsAt, currencies }: Tournament): ScoredBet {
  const currency = currencies.get(bet.currency);
  if (!currency) throw new Error(`no rate for currency ${bet.currency}`);
  return {
    ...bet,
    usdCents: toUsdCents(bet.winAmount, currency),
    inTournament: bet.settledAt >= startsAt && bet.settledAt < endsAt,
  };
}
