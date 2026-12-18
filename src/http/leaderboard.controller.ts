import { Controller, Get, Headers } from "@nestjs/common";
import { type Leaderboard, LeaderboardRepository } from "../repositories/leaderboard.repository.ts";

@Controller("leaderboard")
export class LeaderboardController {
  constructor(private readonly leaderboard: LeaderboardRepository) {}

  /** X-Player-Id is trusted: a gateway in front of the service has checked the player and set it. */
  @Get()
  get(@Headers("x-player-id") playerId: string | undefined): Promise<Leaderboard> {
    return this.leaderboard.get(playerId);
  }
}
