import { afterAll, beforeAll, expect, test } from "vitest";
import { type TestApp, bet, startApp, until } from "./app.ts";

let t: TestApp;
beforeAll(async () => {
  t = await startApp();
});
afterAll(() => t?.close());

const points = async (playerId: string) => (await t.leaderboard(playerId)).player?.points ?? null;

test("events from the queue reach the leaderboard", async () => {
  await t.publish("bet.settled", bet("q1", "vasya", 2500));
  await t.publish("bet.settled", bet("q2", "vasya", 1000));
  await until(async () => (await points("vasya")) === 35, "35 points");
  await t.publish("bet.rollback", { betId: "q1" });
  await until(async () => (await points("vasya")) === 10, "10 points");
});

test("an invalid event goes to the dead letter queue and does not stop the others", async () => {
  const invalid: [string, unknown][] = [
    ["bet.settled", "not json"],
    ["bet.settled", "null"],
    ["bet.unknown", {}],
    ["bet.rollback", {}],
    ["bet.settled", bet("x", "bad", 10.7)],
    ["bet.settled", bet("x", "bad", -1)],
    ["bet.settled", bet("x", "bad", 100, 1, { winAmount: "100" })],
    ["bet.settled", bet("x", "bad", 100, 1, { currency: "XXX" })],
    ["bet.settled", bet("x", "bad", 100, 1, { settledAt: "yesterday" })],
    ["bet.settled", bet("x", "bad", 100, 1, { settledAt: "2026-02-30T00:00:00Z" })],
    ["bet.settled", bet("x", "bad", 100, 1, { settledAt: "2026-12-01T24:00:00Z" })],
    ["bet.settled", bet("x", " bad ", 100)],
    ["bet.settled", bet("\ud800", "bad", 100)],
    ["bet.settled", bet("x", "bad", 100, 1, { playerId: undefined })],
  ];
  for (const [type, body] of invalid) await t.publish(type, body);
  await t.publish("bet.settled", bet("q3", "good", 2500));
  await until(async () => (await points("good")) === 25, "the valid event is processed");
  await until(async () => (await t.deadCount()) === invalid.length, "all invalid events are set aside");
  expect(await points("bad")).toBeNull();
  expect(t.logs.filter((l) => l.includes("dead letter queue"))).toHaveLength(invalid.length);
});

test("a bet from the future is set aside and can be sent again with the right time", async () => {
  const dead = await t.deadCount();
  await t.publish("bet.settled", bet("f1", "marty", 2500, 1, { settledAt: "2062-12-10T00:00:00Z" }));
  await until(async () => (await t.deadCount()) === dead + 1, "the event is set aside");
  expect(await points("marty")).toBeNull();
  await t.publish("bet.settled", bet("f1", "marty", 2500));
  await until(async () => (await points("marty")) === 25, "the corrected event counts");
});

test("an event is tried again while the database fails, and is not set aside", async () => {
  const dead = await t.deadCount();
  await t.db.query("ALTER TABLE bets RENAME TO bets_away");
  await t.publish("bet.settled", bet("q4", "patient", 2500));
  const failures = () => t.logs.filter((l) => l.includes("tried again")).length;
  await until(() => failures() >= 3, "three failed attempts");
  await t.db.query("ALTER TABLE bets_away RENAME TO bets");
  await until(async () => (await points("patient")) === 25, "the event is processed");
  expect(await t.deadCount()).toBe(dead);
});

test("a database connection lost in the middle of an event does not stop the service", async () => {
  const locker = await t.db.connect();
  await locker.query("BEGIN; LOCK TABLE bets");
  await t.publish("bet.settled", bet("q6", "survivor", 2500));
  await until(async () => {
    const { rowCount } = await locker.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    return rowCount === 1;
  }, "the connection that waits for the lock is cut");
  await locker.query("ROLLBACK");
  locker.release();
  await until(async () => (await points("survivor")) === 25, "the event is processed");
});

test("the consumer comes back after a lost connection", async () => {
  // biome-ignore lint/suspicious/noExplicitAny: reaches into the consumer to cut its connection
  const consumer = t.app.get<any>((await import("../src/messaging/bets.consumer.ts")).BetsConsumer);
  const before = consumer.connection;
  before.connection.stream.destroy(new Error("cut by the test"));
  await until(() => consumer.isConnected() && consumer.connection !== before, "a new connection");
  await t.publish("bet.settled", bet("q5", "back", 2500));
  await until(async () => (await points("back")) === 25, "the event is processed");
});
