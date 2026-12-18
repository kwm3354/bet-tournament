import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { type INestApplication, Logger, type LoggerService } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { type ChannelModel, type ConfirmChannel, connect } from "amqplib";
import pg from "pg";
import { AppModule } from "../src/app.module.ts";
import { CONFIG, type Config, loadConfig } from "../src/config.ts";
import { declareQueues } from "../src/messaging/queue.ts";
import { DB, type Db } from "../src/repositories/db.module.ts";
import type { Leaderboard } from "../src/repositories/leaderboard.repository.ts";

export interface TestApp {
  app: INestApplication;
  url: string;
  db: Db;
  config: Config;
  /** Every line the app logged. */
  logs: string[];
  /** Publishes to the app's queue and waits until RabbitMQ has the message. */
  publish(type: string, body: unknown): Promise<void>;
  deadCount(): Promise<number>;
  leaderboard(playerId?: string): Promise<Leaderboard>;
  close(): Promise<void>;
}

/** Boots the whole app with a database and a queue of its own. */
export async function startApp(overrides: Partial<Config> = {}): Promise<TestApp> {
  const name = `t_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const databaseUrl = new URL(process.env.TEST_DATABASE_URL ?? "");
  databaseUrl.pathname = `/${name}`;

  const config: Config = {
    ...loadConfig({
      DATABASE_URL: databaseUrl.toString(),
      RABBITMQ_URL: process.env.TEST_RABBITMQ_URL,
      QUEUE: name,
      RETRY_DELAY_MS: "50",
    }),
    ...overrides,
  };
  const logs: string[] = [];
  const keep = (message: unknown) => void logs.push(String(message));
  const logger: LoggerService = { log: keep, warn: keep, error: keep };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CONFIG)
    .useValue(config)
    .compile();
  const app = moduleRef.createNestApplication();
  Logger.overrideLogger(logger);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();

  const connection: ChannelModel = await connect(process.env.TEST_RABBITMQ_URL ?? "");
  const channel: ConfirmChannel = await connection.createConfirmChannel();
  await declareQueues(channel, name);

  return {
    app,
    url,
    db: app.get<Db>(DB),
    config,
    logs,
    async publish(type, body) {
      const content = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
      channel.sendToQueue(name, content, { type });
      await channel.waitForConfirms();
    },
    deadCount: async () => (await channel.checkQueue(`${name}.dead`)).messageCount,
    async leaderboard(playerId) {
      const r = await fetch(`${url}/leaderboard`, {
        headers: playerId === undefined ? {} : { "X-Player-Id": playerId },
      });
      if (r.status !== 200) throw new Error(`leaderboard answered ${r.status}`);
      return (await r.json()) as Leaderboard;
    },
    async close() {
      await connection.close();
      await app.close();
    },
  };
}

/** Waits for a condition with a deadline. */
export async function until(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`did not happen: ${what}`);
    await delay(20);
  }
}

/** The body of bet.settled; `at` is the minute after the start of the tournament. */
export function bet(betId: string, playerId: string, winAmount: number, at = 1, more: object = {}) {
  const settledAt = new Date(Date.parse("2026-12-01T00:00:00Z") + at * 60_000).toISOString();
  return { betId, playerId, currency: "USD", stake: 1000, winAmount, settledAt, ...more };
}
