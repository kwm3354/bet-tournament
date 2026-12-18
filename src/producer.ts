import { randomBytes } from "node:crypto";
import { connect } from "amqplib";
import { loadConfig } from "./config.ts";
import { declareQueues } from "./messaging/queue.ts";

// Plays the betting platform: sends the events of a scenario and prints what must come out.
// Usage: node dist/producer.js <scenario>

const config = loadConfig();
const run = randomBytes(3).toString("hex"); // every run has its own bets and players
const { startsAt } = config.tournament;

interface Message {
  type: string;
  body: string;
}

const at = (minute: number): string => new Date(startsAt.getTime() + minute * 60_000).toISOString();

const settled = (bet: string, player: string, winAmount: number, more: object = {}): Message => ({
  type: "bet.settled",
  body: JSON.stringify({
    betId: `${bet}-${run}`,
    playerId: `${player}-${run}`,
    currency: "USD",
    stake: 1000,
    winAmount,
    settledAt: at(1),
    ...more,
  }),
});
const rollback = (bet: string): Message => ({
  type: "bet.rollback",
  body: JSON.stringify({ betId: `${bet}-${run}` }),
});

const scenarios: Record<string, { messages: () => Message[]; expect: string[] }> = {
  normal: {
    messages: () => {
      const codes = [...config.tournament.currencies.keys()];
      return Array.from({ length: 600 }, (_, i) =>
        settled(`normal${i}`, `player${i % 150}`, i % 3 === 0 ? 0 : 1000 + ((i * 7919) % 50_000), {
          currency: codes[i % codes.length],
          settledAt: at(i),
        }),
      );
    },
    expect: [`150 players player0-${run} ... player149-${run}, the top shows 100 of them`],
  },
  duplicate: {
    messages: () => [settled("dup", "dup", 2500), settled("dup", "dup", 2500), settled("dup", "dup", 4000)],
    expect: [`dup-${run}: 25 points; the log has a warning about the version with 4000`],
  },
  rollback: {
    messages: () => [settled("rb1", "rb", 2500), settled("rb2", "rb", 1000), rollback("rb1")],
    expect: [`rb-${run}: 10 points`],
  },
  "out-of-order": {
    messages: () => [rollback("ooo1"), settled("ooo1", "ooo", 2500), settled("ooo2", "ooo", 1000)],
    expect: [`ooo-${run}: 10 points`],
  },
  invalid: {
    messages: () => [
      { type: "bet.settled", body: "not json" },
      settled("bad1", "bad", 2500, { currency: "XXX" }),
      settled("bad2", "bad", 10.7),
      { type: "bet.unknown", body: "{}" },
      settled("good", "good", 2500),
    ],
    expect: [`good-${run}: 25 points`, `bad-${run}: player is null`, `4 more events in ${config.queue}.dead`],
  },
};

const name = process.argv[2] ?? "";
const names = name === "all" ? Object.keys(scenarios) : [name];
if (names.some((n) => !Object.hasOwn(scenarios, n))) {
  console.error(`Usage: producer <${[...Object.keys(scenarios), "all"].join(" | ")}>`);
  process.exit(1);
}

const connection = await connect(config.rabbitUrl);
const channel = await connection.createConfirmChannel();
await declareQueues(channel, config.queue);
for (const n of names) {
  const scenario = scenarios[n]!;
  const messages = scenario.messages();
  for (const m of messages) {
    channel.sendToQueue(config.queue, Buffer.from(m.body), {
      type: m.type,
      contentType: "application/json",
      persistent: true,
    });
  }
  await channel.waitForConfirms();
  console.log(`${n}: sent ${messages.length} events. Expected:`);
  for (const line of scenario.expect) console.log(`  ${line}`);
}
await connection.close();
