# Турнир на ставках

Сервис читает события ставок из RabbitMQ, начисляет очки и показывает лидерборд.
Стек: NestJS, PostgreSQL, RabbitMQ.

- 1 очко за каждый 1 USD выплаты (`winAmount`), валюты переводятся по курсу из конфига.
- `bet.rollback` отменяет ставку, её очки снимаются.
- Повторы и нарушенный порядок событий на результат не влияют.

Почему сделано именно так: [DECISIONS.md](DECISIONS.md). Правила для агентов: [AGENTS.md](AGENTS.md).

## Запуск

Нужен Docker с Compose.

```
docker compose up -d --build --wait
```

Отправить события и посмотреть результат:

```
docker compose exec app node dist/producer.js normal
curl http://127.0.0.1:31080/leaderboard
```

Продюсер печатает, какой результат ожидается и какие id игроков получились. Место игрока:

```
curl -H 'X-Player-Id: <id игрока>' http://127.0.0.1:31080/leaderboard
```

| Сценарий продюсера | Что проверяет |
|---|---|
| `normal` | 600 ставок, 150 игроков, все валюты |
| `duplicate` | повтор события, в том числе с другой суммой |
| `rollback` | отмена ставки |
| `out-of-order` | отмена пришла раньше ставки |
| `invalid` | невалидные события уходят в `bet-events.dead` |
| `all` | всё сразу |

Интерфейс RabbitMQ: http://127.0.0.1:31673 (app / app). Порты меняются переменными `APP_PORT`, `PG_PORT`,
`RABBIT_PORT`, `RABBIT_UI_PORT`. Остановить и удалить данные: `docker compose down -v`.

## События

Очередь `bet-events`. Тип события передаётся в свойстве `type` сообщения, тело это JSON.

`bet.settled`:

```json
{ "betId": "b1", "playerId": "p1", "currency": "USD", "stake": 1000, "winAmount": 2500, "settledAt": "2026-12-10T12:00:00Z" }
```

`bet.rollback`:

```json
{ "betId": "b1" }
```

**Суммы в минорных единицах:** `2500` это 25 USD. Для проигранной ставки `winAmount` равен 0.

## Лидерборд

`GET /leaderboard`, заголовок `X-Player-Id` необязателен.

```json
{
  "top": [{ "position": 1, "playerId": "p1", "points": 25 }],
  "player": { "position": 1, "playerId": "p1", "points": 25 }
}
```

`player` равен `null`, если заголовка нет или у игрока нет засчитанных ставок. Заголовку сервис доверяет,
поэтому должен стоять за шлюзом, который проверяет игрока.

`GET /health` отвечает 200, когда доступны PostgreSQL и RabbitMQ, иначе 503.

## Настройки турнира

`config/tournament.json`: даты турнира, валюты, число знаков и курс к USD. После изменения:
`docker compose restart app`.

## Проверки

Нужны Node.js 22 и Docker.

```
npm ci
npm run verify   # типы, линтер, тесты; PostgreSQL и RabbitMQ поднимаются сами
npm run e2e      # полный путь на запущенном стеке, в том числе kill сервиса посреди работы
```

`npm run e2e` добавляет в базу стека своих игроков.

## Чего нет

Авторизации, нескольких турниров и вендоров, миграций схемы, доставки алертов, нагрузочных измерений.
