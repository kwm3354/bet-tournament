import { Module } from "@nestjs/common";
import { ConfigModule } from "./config.ts";
import { HealthController } from "./http/health.controller.ts";
import { LeaderboardController } from "./http/leaderboard.controller.ts";
import { BetsConsumer } from "./messaging/bets.consumer.ts";
import { BetsRepository } from "./repositories/bets.repository.ts";
import { DbModule } from "./repositories/db.module.ts";
import { LeaderboardRepository } from "./repositories/leaderboard.repository.ts";
import { BetsService } from "./services/bets.service.ts";

// ConfigModule and DbModule are global: any provider can inject CONFIG and DB.
@Module({
  imports: [ConfigModule, DbModule],
  controllers: [HealthController, LeaderboardController],
  providers: [BetsRepository, BetsService, BetsConsumer, LeaderboardRepository],
})
export class AppModule {}
