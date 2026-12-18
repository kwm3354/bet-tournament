import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { parseEvent } from "../src/messaging/event-parser.ts";
import { BetsService } from "../src/services/bets.service.ts";
import { type TestApp, bet, startApp } from "./app.ts";

// The rules of the tournament. Events go straight to the service; the queue has its own tests.

let t: TestApp;
beforeAll(async () => {
  t = await startApp();
});
afterAll(() => t?.close());
beforeEach(async () => {
  await t.db.query("TRUNCATE bets, player_scores");
  t.logs.length = 0;
});

// Later than every bet here, so that the last day of the tournament can be tested.
const now = new Date("2028-01-01T00:00:00Z");
const apply = (type: string, body: unknown) =>
  t.app
    .get(BetsService)
    .apply(parseEvent(type, Buffer.from(JSON.stringify(body)), t.config.tournament.currencies, now));
const settle = (...args: Parameters<typeof bet>) => apply("bet.settled", bet(...args));
const rollback = (betId: string) => apply("bet.rollback", { betId });
const points = async (playerId: string) => (await t.leaderboard(playerId)).player?.points ?? null;

test("points come from the whole payout, converted to USD", async () => {
  await settle("b1", "vasya", 2500);
  await settle("b2", "vasya", 10_000, 2, { currency: "EUR" });
  expect(await points("vasya")).toBe(25 + 110);
});

test("cents add up before they are rounded, and a rollback takes exact cents", async () => {
  for (const id of ["b1", "b2", "b3"]) await settle(id, "vasya", 90);
  expect(await points("vasya")).toBe(2);
  await rollback("b1");
  expect(await points("vasya")).toBe(1);
});

test("a repeated bet counts once; other data is ignored and logged", async () => {
  await settle("b1", "vasya", 2500);
  await settle("b1", "vasya", 2500);
  expect(t.logs).toEqual([]);
  await settle("b1", "vasya", 4000);
  expect(await points("vasya")).toBe(25);
  expect(t.logs).toHaveLength(1);
  expect(t.logs[0]).toMatch(/"winAmount":2500.*"winAmount":4000/);
});

test("a rollback is final, may repeat and may come before the bet", async () => {
  await settle("b1", "vasya", 2500);
  await settle("b2", "vasya", 1000);
  await rollback("b1");
  await rollback("b1");
  await settle("b1", "vasya", 2500);
  expect(await points("vasya")).toBe(10);

  await rollback("b3");
  await settle("b3", "vasya", 9900);
  expect(await points("vasya")).toBe(10);
  const { rows } = await t.db.query("SELECT win_amount FROM bets WHERE bet_id = 'b3'");
  expect(rows[0].win_amount).toBe("9900"); // kept for analysis
});

test("who is a participant", async () => {
  await settle("b1", "loser", 0);
  expect(await t.leaderboard("loser")).toEqual({
    top: [{ position: 1, playerId: "loser", points: 0 }],
    player: { position: 1, playerId: "loser", points: 0 },
  });
  expect((await t.leaderboard("stranger")).player).toBeNull();
  expect((await t.leaderboard()).player).toBeNull();
  await rollback("b1"); // the only bet
  expect(await t.leaderboard("loser")).toEqual({ top: [], player: null });
});

test("only bets settled within the tournament dates count", async () => {
  const on = (settledAt: string) => ({ settledAt });
  await settle("b1", "early", 2500, 0, on("2026-11-30T23:59:59.999Z"));
  await settle("b2", "first", 2500, 0, on("2026-12-01T00:00:00Z"));
  await settle("b3", "last", 2500, 0, on("2027-11-30T23:59:59.999Z"));
  await settle("b4", "late", 2500, 0, on("2027-12-01T00:00:00Z"));
  await rollback("b1");
  expect((await t.leaderboard()).top.map((p) => p.playerId)).toEqual(["first", "last"]);
});

test("a tie is broken by cents, then by the time of the last win, then by id", async () => {
  await settle("b1", "olya", 4010, 14 * 60);
  await settle("b2", "petya", 4010, 11 * 60);
  await settle("b3", "vasya", 4090, 15 * 60);
  await settle("b4", "anya", 5000, 12 * 60);
  await settle("b5", "zoya", 0, 1);
  await settle("b6", "boris", 0, 2);
  await settle("b7", "petya", 0, 20 * 60); // a lost bet does not move the time
  const order = async () => (await t.leaderboard()).top.map((p) => `${p.position} ${p.playerId} ${p.points}`);
  expect(await order()).toEqual([
    "1 anya 50",
    "2 vasya 40",
    "3 petya 40",
    "4 olya 40",
    "5 boris 0",
    "6 zoya 0",
  ]);

  // After a rollback the time goes back to the last win that is left.
  await settle("b8", "olya", 100, 30 * 60);
  await rollback("b8");
  await settle("b9", "late", 4010, 20 * 60);
  expect((await order()).slice(2, 5)).toEqual(["3 petya 40", "4 olya 40", "5 late 40"]);
});

test("wins that arrive out of order keep the time of the latest one", async () => {
  await settle("b1", "vasya", 1000, 30);
  await settle("b2", "vasya", 1000, 10); // settled earlier, arrived later
  await settle("b3", "petya", 2000, 20);
  expect((await t.leaderboard()).top.map((p) => p.playerId)).toEqual(["petya", "vasya"]);
});

test("the top has 100 places, and a player below it still sees the own place", async () => {
  for (let i = 1; i <= 105; i++) await settle(`b${i}`, `p${i}`, (200 - i) * 100);
  const board = await t.leaderboard("p105");
  expect(board.top).toHaveLength(100);
  expect(board.top[99]).toEqual({ position: 100, playerId: "p100", points: 100 });
  expect(board.player).toEqual({ position: 105, playerId: "p105", points: 95 });
});

// Every number in `settles` and `rollbacks` is one delivery; its value is the moment it arrives.
const arbitraryBet = fc.record({
  player: fc.integer({ min: 0, max: 4 }),
  win: fc.oneof(fc.constantFrom(0, 50, 100), fc.integer({ min: 1, max: 400 })), // few values: many ties
  minute: fc.integer({ min: 0, max: 5 }),
  settles: fc.array(fc.nat(1000), { minLength: 1, maxLength: 3 }),
  rollbacks: fc.oneof(fc.constant([]), fc.array(fc.nat(1000), { minLength: 1, maxLength: 2 })),
});

test("any order, repeats and parallel work give the same table as a naive count", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(arbitraryBet, { minLength: 1, maxLength: 30 }), async (bets) => {
      await t.db.query("TRUNCATE bets, player_scores");
      const deliveries = bets.flatMap((b, i) => [
        ...b.settles.map((at) => ({ at, run: () => settle(`b${i}`, `p${b.player}`, b.win, b.minute) })),
        ...b.rollbacks.map((at) => ({ at, run: () => rollback(`b${i}`) })),
      ]);
      deliveries.sort((a, b) => a.at - b.at);
      while (deliveries.length) await Promise.all(deliveries.splice(0, 8).map((d) => d.run()));

      const expected = [0, 1, 2, 3, 4]
        .map((player) => {
          const counted = bets.filter((b) => b.player === player && b.rollbacks.length === 0);
          return {
            playerId: `p${player}`,
            bets: counted.length,
            cents: counted.reduce((sum, b) => sum + b.win, 0),
            last: Math.max(-1, ...counted.filter((b) => b.win > 0).map((b) => b.minute)),
          };
        })
        .filter((p) => p.bets > 0)
        .sort((a, b) => b.cents - a.cents || a.last - b.last || (a.playerId < b.playerId ? -1 : 1))
        .map((p, i) => ({ position: i + 1, playerId: p.playerId, points: Math.floor(p.cents / 100) }));
      expect((await t.leaderboard()).top).toEqual(expected);
    }),
    { numRuns: 60 },
  );
});
