import { expect, test } from "vitest";
import { startApp, until } from "./app.ts";

test("health is 200 when both dependencies answer", async () => {
  const t = await startApp();
  const get = () => fetch(`${t.url}/health`);
  await until(async () => (await get()).status === 200, "health is 200");
  expect(await (await get()).json()).toEqual({ ok: true, postgres: true, rabbitmq: true });
  await t.close();
});

test("without RabbitMQ health is 503 and the leaderboard still answers", async () => {
  const t = await startApp({ rabbitUrl: "amqp://127.0.0.1:1" });
  const r = await fetch(`${t.url}/health`);
  expect(r.status).toBe(503);
  expect(await r.json()).toMatchObject({ ok: false, postgres: true, rabbitmq: false });
  expect(await t.leaderboard()).toEqual({ top: [], player: null });
  await t.close();
});
