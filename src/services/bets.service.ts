import { Inject, Injectable, Logger } from "@nestjs/common";
import { CONFIG, type Config } from "../config.ts";
import type { Bet, BetEvent } from "../domain/bet.ts";
import { scoreBet } from "../domain/scoring.ts";
import { BetsRepository } from "../repositories/bets.repository.ts";

/**
 * What happens on each event. Any event may come twice, late, out of order or at the same time as
 * another one: the result is the same.
 *
 * Locks are always taken in one order, the bet and then the player, so two events cannot deadlock.
 */
@Injectable()
export class BetsService {
  private readonly log = new Logger(BetsService.name);

  constructor(
    private readonly bets: BetsRepository,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  apply(event: BetEvent): Promise<void> {
    return event.type === "bet.settled" ? this.settle(event.bet) : this.rollback(event.betId);
  }

  private async settle(incoming: Bet): Promise<void> {
    const bet = scoreBet(incoming, this.config.tournament);
    await this.bets.transaction(async (tx) => {
      if (await tx.insertBet(bet)) {
        if (!bet.inTournament) return;
        const lastWinAt = bet.usdCents > 0n ? bet.settledAt : null;
        await tx.addToScore(bet.playerId, { usdCents: bet.usdCents, lastWinAt });
        return;
      }
      // The cancellation came first: keep the bet for the record, give no points.
      if (await tx.fillCancelledBet(bet)) return;
      // A repeat: the first version stays.
      this.warnIfDifferent(await tx.getBet(bet.betId), incoming);
    });
  }

  private async rollback(betId: string): Promise<void> {
    await this.bets.transaction(async (tx) => {
      const playerId = await tx.cancelBet(betId);
      if (playerId === null) return;
      // The lock comes first, so the count sees every bet committed before it.
      await tx.lockScore(playerId);
      const score = await tx.countScore(playerId);
      if (score) await tx.replaceScore(playerId, score);
      else await tx.deleteScore(playerId); // no counted bets: not a participant any more
    });
  }

  private warnIfDifferent(kept: Bet, ignored: Bet): void {
    const same = (Object.keys(kept) as (keyof Bet)[]).every(
      (key) => kept[key].valueOf() === ignored[key].valueOf(),
    );
    if (!same) {
      this.log.warn(
        `bet came again with other data, the first version is kept: ${JSON.stringify({ kept, ignored })}`,
      );
    }
  }
}
