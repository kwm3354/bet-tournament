import { Inject, Injectable } from "@nestjs/common";
import { DB, type Db } from "./db.module.ts";

export interface Place {
  position: number;
  playerId: string;
  points: number;
}

export interface Leaderboard {
  top: Place[];
  /** The player who asks; null when there is no such participant. */
  player: Place | null;
}

@Injectable()
export class LeaderboardRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** One statement, so the top and the player's place come from the same moment. */
  async get(playerId: string | undefined): Promise<Leaderboard> {
    const { rows } = await this.db.query(
      `(SELECT 'top' AS part, player_id, usd_cents / 100 AS points,
               row_number() OVER (ORDER BY -usd_cents, last_win_at, player_id) AS position
        FROM player_scores ORDER BY -usd_cents, last_win_at, player_id LIMIT 100)
       UNION ALL
       SELECT 'player', me.player_id, me.usd_cents / 100,
              1 + (SELECT count(*) FROM player_scores o
                   WHERE (-o.usd_cents, o.last_win_at, o.player_id) < (-me.usd_cents, me.last_win_at, me.player_id))
       FROM player_scores me WHERE me.player_id = $1
       ORDER BY position`,
      [playerId ?? null],
    );
    const places = (part: string): Place[] =>
      rows
        .filter((r) => r.part === part)
        .map((r) => ({
          position: Number(r.position),
          playerId: r.player_id,
          points: Number(r.points),
        }));
    return { top: places("top"), player: places("player")[0] ?? null };
  }
}
