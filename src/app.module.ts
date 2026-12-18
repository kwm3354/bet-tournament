import { Module } from "@nestjs/common";
import { BetsService } from "./betting/bets.service.ts";
import { BetsConsumer } from "./betting/consumer.ts";
import { ConfigModule } from "./config.ts";
import { DbModule } from "./db.module.ts";
import { HealthController } from "./health/health.controller.ts";
import { LeaderboardController } from "./leaderboard/leaderboard.controller.ts";
import { LeaderboardService } from "./leaderboard/leaderboard.service.ts";

// ConfigModule and DbModule are global: any provider can inject CONFIG and DB.
@Module({
  imports: [ConfigModule, DbModule],
  controllers: [HealthController, LeaderboardController],
  providers: [BetsService, BetsConsumer, LeaderboardService],
})
export class AppModule {}
