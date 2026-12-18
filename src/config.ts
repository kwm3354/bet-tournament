import { readFileSync } from "node:fs";
import { Global, Module } from "@nestjs/common";
import { type Currency, isRate } from "./money.ts";

export interface Tournament {
  /** A bet counts when startsAt <= settledAt < endsAt. */
  startsAt: Date;
  endsAt: Date;
  currencies: Map<string, Currency>;
}

export interface Config {
  databaseUrl: string;
  rabbitUrl: string;
  /** Queue with the bet events. Events that cannot be processed go to `<queue>.dead`. */
  queue: string;
  /** Pause before a failed event or a lost connection is tried again. */
  retryDelayMs: number;
  port: number;
  tournament: Tournament;
}

/** Injection token for the config. Tests replace it with `overrideProvider(CONFIG)`. */
export const CONFIG = Symbol("CONFIG");

export function loadTournament(path: string): Tournament {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const startsAt = new Date(raw.startsAt);
  const endsAt = new Date(raw.endsAt);
  if (!(startsAt < endsAt)) throw new Error(`${path}: startsAt must be a date before endsAt`);
  const currencies = new Map<string, Currency>();
  for (const [code, c] of Object.entries<Currency>(raw.currencies)) {
    if (!Number.isInteger(c.decimals) || c.decimals < 0 || c.decimals > 8 || !isRate(c.usdRate)) {
      throw new Error(`${path}: bad settings of currency ${code}`);
    }
    currencies.set(code, { decimals: c.decimals, usdRate: c.usdRate });
  }
  return { startsAt, endsAt, currencies };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  return {
    databaseUrl: need("DATABASE_URL"),
    rabbitUrl: need("RABBITMQ_URL"),
    queue: env.QUEUE ?? "bet-events",
    retryDelayMs: Number(env.RETRY_DELAY_MS ?? 1000),
    port: Number(env.PORT ?? 3000),
    tournament: loadTournament(env.TOURNAMENT_CONFIG ?? "config/tournament.json"),
  };
}

@Global()
@Module({
  providers: [{ provide: CONFIG, useFactory: () => loadConfig() }],
  exports: [CONFIG],
})
export class ConfigModule {}
