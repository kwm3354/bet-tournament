import { readFile } from "node:fs/promises";
import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import pg from "pg";
import { CONFIG, type Config } from "../config.ts";

export type Db = pg.Pool;

/** Injection token for the PostgreSQL pool: `@Inject(DB) private readonly db: Db`. */
export const DB = Symbol("DB");

export async function transaction<T>(db: Db, fn: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  let broken: Error | undefined;
  // The pool listens only to idle clients. A connection lost in the middle of a transaction would
  // otherwise be an unhandled error event and stop the process.
  const onError = (e: Error) => {
    broken = e;
  };
  tx.on("error", onError);
  try {
    await tx.query("BEGIN");
    const result = await fn(tx);
    await tx.query("COMMIT");
    return result;
  } catch (e) {
    await tx.query("ROLLBACK").catch((lost: Error) => {
      broken = lost;
    });
    throw e;
  } finally {
    if (!broken) tx.off("error", onError);
    tx.release(broken);
  }
}

/** Any fixed number: processes that start together create the tables one after another. */
const SCHEMA_LOCK = 7_340_012;

/** Creates the tables in an empty database. There are no migrations: an existing schema is left as it is. */
export async function createSchema(db: Db): Promise<void> {
  const sql = await readFile(new URL("schema.sql", import.meta.url), "utf8");
  await transaction(db, async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [SCHEMA_LOCK]);
    const { rows } = await tx.query("SELECT to_regclass('bets') IS NOT NULL AS present");
    if (!rows[0].present) await tx.query(sql);
  });
}

@Global()
@Module({
  providers: [
    {
      provide: DB,
      inject: [CONFIG],
      useFactory: (config: Config): Db => {
        const pool = new pg.Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 2000 });
        // Without a listener an idle connection that breaks would stop the process.
        pool.on("error", (e) => new Logger("Db").error(`connection lost: ${e.message}`));
        return pool;
      },
    },
  ],
  exports: [DB],
})
export class DbModule implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onModuleInit(): Promise<void> {
    await createSchema(this.db);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.db.end();
  }
}
