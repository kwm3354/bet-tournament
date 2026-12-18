// The reviewer's path on the running stack: the real producer, RabbitMQ, the service, PostgreSQL, HTTP.
// Start the stack first: docker compose up -d --build --wait
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const url = `http://127.0.0.1:${process.env.APP_PORT ?? 31080}`;
const compose = (...args) => execFileSync("docker", ["compose", ...args], { encoding: "utf8" });
const sql = (query) =>
  compose("exec", "-T", "postgres", "psql", "-U", "app", "-d", "app", "-Atc", query).trim();

/** Runs a scenario in a container of its own, so it works while the service is down. Returns the run id. */
function produce(scenario) {
  const out = compose("run", "--rm", "--no-deps", "-T", "app", "node", "dist/producer.js", scenario);
  return /-([0-9a-f]{6})\b/.exec(out)[1];
}
const player = async (id) => {
  const r = await fetch(`${url}/leaderboard`, { headers: { "X-Player-Id": id } });
  return (await r.json()).player;
};
async function until(what, check) {
  const deadline = Date.now() + 30_000;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last === true) return console.log(`ok    ${what}`);
    await delay(100);
  }
  throw new Error(`FAILED ${what}; last seen: ${JSON.stringify(last)}`);
}
const bets = (pattern, count) => async () => {
  const n = Number(sql(`SELECT count(*) FROM bets WHERE bet_id LIKE '${pattern}'`));
  return n === count || n;
};
const points = (id, expected) => async () => {
  const p = await player(id);
  return (p?.points ?? null) === expected || p;
};

let run = produce("duplicate");
await until("duplicate: 25 points", points(`dup-${run}`, 25));

run = produce("rollback");
await until("rollback: all events are in", async () => {
  const n = sql(`SELECT count(*), count(rolled_back_at) FROM bets WHERE bet_id LIKE 'rb%-${run}'`);
  return n === "2|1" || n;
});
await until("rollback: 10 points", points(`rb-${run}`, 10));

run = produce("out-of-order");
await until("out-of-order: 10 points", points(`ooo-${run}`, 10));

run = produce("invalid");
await until("invalid: the valid event gives 25 points", points(`good-${run}`, 25));
await until("invalid: the player of the bad events is not a participant", points(`bad-${run}`, null));

// The service is killed in the middle of its work and started again.
compose("kill", "app");
run = produce("normal");
compose("start", "app");
await until("kill: some bets are processed", async () => {
  const n = Number(sql(`SELECT count(*) FROM bets WHERE bet_id LIKE 'normal%-${run}'`));
  return n > 0 || n;
});
compose("kill", "app");
const before = Number(sql(`SELECT count(*) FROM bets WHERE bet_id LIKE 'normal%-${run}'`));
console.log(`      killed with ${before} of 600 bets processed`);
compose("up", "-d", "--wait", "app");
await until("kill: all 600 bets are processed", bets(`normal%-${run}`, 600));
const totalsMatch = async () => {
  const wrong = sql(`SELECT count(*) FROM player_scores s FULL JOIN
    (SELECT player_id, sum(usd_cents) AS cents FROM bets
     WHERE in_tournament AND rolled_back_at IS NULL GROUP BY 1) b USING (player_id)
    WHERE s.usd_cents IS DISTINCT FROM b.cents`);
  return wrong === "0" || wrong;
};
await until("kill: every total equals the sum of its bets", totalsMatch);

// PostgreSQL is restarted in the middle of the work. The service must live through it by itself.
const started = () =>
  execFileSync("docker", ["inspect", "-f", "{{.State.StartedAt}}", compose("ps", "-q", "app").trim()], {
    encoding: "utf8",
  });
const startedBefore = started();
run = produce("normal");
compose("restart", "postgres");
compose("up", "-d", "--wait", "postgres");
await until("postgres restart: all 600 bets are processed", bets(`normal%-${run}`, 600));
await until("postgres restart: every total equals the sum of its bets", totalsMatch);
await until("postgres restart: the service did not restart", async () => started() === startedBefore);
await until("the top has 100 places", async () => {
  const { top } = await (await fetch(`${url}/leaderboard`)).json();
  return top.length === 100 || top.length;
});
