import { Inject, Injectable, Logger } from "@nestjs/common";
import { CONFIG, type Config } from "../config.ts";
import { DB, type Db, transaction } from "../db.module.ts";
import { type Currency, toUsdCents } from "../money.ts";
import type { BetEvent, BetRollback, BetSettled } from "./events.ts";

/**
 * Applies bet events to the bets and the scores. Any event may come twice, late, out of order or at
 * the same time as another one: the result is the same.
 *
 * Locks are always taken in one order, the bet and then the player, so two events cannot deadlock.
 */
@Injectable()
export class BetsService {
  private readonly log = new Logger(BetsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  apply(event: BetEvent): Promise<void> {
    return event.type === "bet.settled" ? this.settle(event) : this.rollback(event);
  }

  private async settle(bet: BetSettled): Promise<void> {
    const { startsAt, endsAt, currencies } = this.config.tournament;
    const usdCents = toUsdCents(bet.winAmount, currencies.get(bet.currency) as Currency);
    const inTournament = bet.settledAt >= startsAt && bet.settledAt < endsAt;
    const values = [
      bet.betId,
      bet.playerId,
      bet.currency,
      bet.stake,
      bet.winAmount,
      bet.settledAt,
      usdCents,
      inTournament,
    ];

    await transaction(this.db, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO bets (bet_id, player_id, currency, stake, win_amount, settled_at, usd_cents, in_tournament)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (bet_id) DO NOTHING`,
        values,
      );
      if (inserted.rowCount === 0) {
        // The cancellation came first: keep the bet for the record, give no points.
        const filled = await tx.query(
          `UPDATE bets SET player_id = $2, currency = $3, stake = $4, win_amount = $5, settled_at = $6,
                           usd_cents = $7, in_tournament = $8
           WHERE bet_id = $1 AND player_id IS NULL`,
          values,
        );
        if (filled.rowCount === 0) {
          const { rows } = await tx.query("SELECT * FROM bets WHERE bet_id = $1", [bet.betId]);
          this.warnIfDifferent(rows[0], bet);
        }
        return;
      }
      if (!inTournament) return;
      await tx.query(
        `INSERT INTO player_scores AS s (player_id, usd_cents, last_win_at) VALUES ($1, $2, $3)
         ON CONFLICT (player_id) DO UPDATE SET
           usd_cents = s.usd_cents + EXCLUDED.usd_cents,
           last_win_at = CASE WHEN EXCLUDED.usd_cents = 0 THEN s.last_win_at
                              WHEN s.usd_cents = 0 THEN EXCLUDED.last_win_at
                              ELSE GREATEST(s.last_win_at, EXCLUDED.last_win_at) END`,
        [bet.playerId, usdCents, usdCents > 0n ? bet.settledAt : "infinity"],
      );
    });
  }

  private async rollback({ betId }: BetRollback): Promise<void> {
    await transaction(this.db, async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO bets AS b (bet_id, rolled_back_at) VALUES ($1, now())
         ON CONFLICT (bet_id) DO UPDATE SET rolled_back_at = now() WHERE b.rolled_back_at IS NULL
         RETURNING player_id, in_tournament`,
        [betId],
      );
      // No row: it was cancelled before. Not in the tournament or not settled yet: nothing to take away.
      if (!rows[0]?.in_tournament) return;
      const playerId = rows[0].player_id;

      // The lock comes in a statement of its own, so the next one sees every bet committed before it.
      await tx.query("SELECT 1 FROM player_scores WHERE player_id = $1 FOR UPDATE", [playerId]);
      const left = await tx.query(
        `SELECT count(*)::int AS bets, sum(usd_cents)::bigint AS usd_cents,
                max(settled_at) FILTER (WHERE usd_cents > 0) AS last_win_at
         FROM bets WHERE player_id = $1 AND in_tournament AND rolled_back_at IS NULL`,
        [playerId],
      );
      const { bets, usd_cents, last_win_at } = left.rows[0];
      if (bets === 0) {
        await tx.query("DELETE FROM player_scores WHERE player_id = $1", [playerId]);
      } else {
        await tx.query("UPDATE player_scores SET usd_cents = $2, last_win_at = $3 WHERE player_id = $1", [
          playerId,
          usd_cents,
          last_win_at ?? "infinity",
        ]);
      }
    });
  }

  private warnIfDifferent(row: Record<string, unknown>, bet: BetSettled): void {
    const kept = {
      betId: row.bet_id,
      playerId: row.player_id,
      currency: row.currency,
      stake: Number(row.stake),
      winAmount: Number(row.win_amount),
      settledAt: (row.settled_at as Date).toISOString(),
    };
    const { type, ...rest } = bet;
    const ignored = { ...rest, settledAt: bet.settledAt.toISOString() };
    const same = (Object.keys(kept) as (keyof typeof kept)[]).every((k) => kept[k] === ignored[k]);
    if (!same) {
      this.log.warn(
        `bet came again with other data, the first version is kept: ${JSON.stringify({ kept, ignored })}`,
      );
    }
  }
}
