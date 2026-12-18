import { Inject, Injectable } from "@nestjs/common";
import type pg from "pg";
import type { Bet } from "../domain/bet.ts";
import type { Score, ScoredBet } from "../domain/scoring.ts";
import { DB, type Db, transaction } from "./db.module.ts";

/** All SQL about bets and scores. What the events mean is decided in BetsService. */
@Injectable()
export class BetsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  transaction<T>(work: (tx: BetsTransaction) => Promise<T>): Promise<T> {
    return transaction(this.db, (client) => work(new BetsTransaction(client)));
  }
}

export class BetsTransaction {
  constructor(private readonly client: pg.PoolClient) {}

  /** Returns false when there is already a row with this betId. */
  async insertBet(bet: ScoredBet): Promise<boolean> {
    const { rowCount } = await this.client.query(
      `INSERT INTO bets (bet_id, player_id, currency, stake, win_amount, settled_at, usd_cents, in_tournament)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (bet_id) DO NOTHING`,
      betValues(bet),
    );
    return rowCount === 1;
  }

  /** Adds the data of a bet to its cancellation that came first. Returns false when the data is there. */
  async fillCancelledBet(bet: ScoredBet): Promise<boolean> {
    const { rowCount } = await this.client.query(
      `UPDATE bets SET player_id = $2, currency = $3, stake = $4, win_amount = $5, settled_at = $6,
                       usd_cents = $7, in_tournament = $8
       WHERE bet_id = $1 AND player_id IS NULL`,
      betValues(bet),
    );
    return rowCount === 1;
  }

  async getBet(betId: string): Promise<Bet> {
    const { rows } = await this.client.query(
      "SELECT player_id, currency, stake, win_amount, settled_at FROM bets WHERE bet_id = $1",
      [betId],
    );
    const row = rows[0];
    return {
      betId,
      playerId: row.player_id,
      currency: row.currency,
      stake: Number(row.stake),
      winAmount: Number(row.win_amount),
      settledAt: row.settled_at,
    };
  }

  /**
   * Marks a bet as cancelled, or remembers the cancellation when the bet has not come yet.
   * Returns the player who loses a counted bet, or null when no score changes.
   */
  async cancelBet(betId: string): Promise<string | null> {
    const { rows } = await this.client.query(
      `INSERT INTO bets AS b (bet_id, rolled_back_at) VALUES ($1, now())
       ON CONFLICT (bet_id) DO UPDATE SET rolled_back_at = now() WHERE b.rolled_back_at IS NULL
       RETURNING player_id, in_tournament`,
      [betId],
    );
    return rows[0]?.in_tournament ? rows[0].player_id : null;
  }

  /** Adds one bet to the total of the player in a single statement, so parallel bets are not lost. */
  async addToScore(playerId: string, { usdCents, lastWinAt }: Score): Promise<void> {
    await this.client.query(
      `INSERT INTO player_scores AS s (player_id, usd_cents, last_win_at) VALUES ($1, $2, $3)
       ON CONFLICT (player_id) DO UPDATE SET
         usd_cents = s.usd_cents + EXCLUDED.usd_cents,
         last_win_at = CASE WHEN EXCLUDED.usd_cents = 0 THEN s.last_win_at
                            WHEN s.usd_cents = 0 THEN EXCLUDED.last_win_at
                            ELSE GREATEST(s.last_win_at, EXCLUDED.last_win_at) END`,
      [playerId, usdCents, lastWinAt ?? "infinity"],
    );
  }

  /** Until the transaction ends, no other event changes the score of this player. */
  async lockScore(playerId: string): Promise<void> {
    await this.client.query("SELECT 1 FROM player_scores WHERE player_id = $1 FOR UPDATE", [playerId]);
  }

  /** The score counted from the bets. null when the player has no counted bets. */
  async countScore(playerId: string): Promise<Score | null> {
    const { rows } = await this.client.query(
      `SELECT sum(usd_cents)::bigint AS usd_cents,
              max(settled_at) FILTER (WHERE usd_cents > 0) AS last_win_at
       FROM bets WHERE player_id = $1 AND in_tournament AND rolled_back_at IS NULL`,
      [playerId],
    );
    const { usd_cents, last_win_at } = rows[0];
    return usd_cents === null ? null : { usdCents: BigInt(usd_cents), lastWinAt: last_win_at };
  }

  async replaceScore(playerId: string, { usdCents, lastWinAt }: Score): Promise<void> {
    await this.client.query(
      "UPDATE player_scores SET usd_cents = $2, last_win_at = $3 WHERE player_id = $1",
      [playerId, usdCents, lastWinAt ?? "infinity"],
    );
  }

  async deleteScore(playerId: string): Promise<void> {
    await this.client.query("DELETE FROM player_scores WHERE player_id = $1", [playerId]);
  }
}

function betValues(bet: ScoredBet): unknown[] {
  return [
    bet.betId,
    bet.playerId,
    bet.currency,
    bet.stake,
    bet.winAmount,
    bet.settledAt,
    bet.usdCents,
    bet.inTournament,
  ];
}
