import { Controller, Get, Headers } from "@nestjs/common";
import { type Leaderboard, LeaderboardService } from "./leaderboard.service.ts";

@Controller("leaderboard")
export class LeaderboardController {
  constructor(private readonly leaderboard: LeaderboardService) {}

  /** X-Player-Id is trusted: a gateway in front of the service has checked the player and set it. */
  @Get()
  get(@Headers("x-player-id") playerId: string | undefined): Promise<Leaderboard> {
    return this.leaderboard.get(playerId);
  }
}
