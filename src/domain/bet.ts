export interface Bet {
  betId: string;
  playerId: string;
  currency: string;
  /** Minor units of the currency: 10.70 USD is 1070. */
  stake: number;
  /** The whole payout in minor units. 0 for a lost bet. */
  winAmount: number;
  settledAt: Date;
}

export interface BetSettled {
  type: "bet.settled";
  bet: Bet;
}

export interface BetRollback {
  type: "bet.rollback";
  betId: string;
}

export type BetEvent = BetSettled | BetRollback;
