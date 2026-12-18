import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import { BetsConsumer } from "../messaging/bets.consumer.ts";
import { DB, type Db } from "../repositories/db.module.ts";

@Controller("health")
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly consumer: BetsConsumer,
  ) {}

  @Get()
  async get() {
    const postgres = await this.db.query("SELECT 1").then(
      () => true,
      () => false,
    );
    const rabbitmq = this.consumer.isConnected();
    const health = { ok: postgres && rabbitmq, postgres, rabbitmq };
    if (!health.ok) throw new ServiceUnavailableException(health);
    return health;
  }
}
