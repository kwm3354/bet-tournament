-- One row per betId, the idempotency key. Rows are never deleted: they are kept for later analysis.
-- A cancellation that came before its bet is a row with only bet_id and rolled_back_at.
CREATE TABLE bets (
  bet_id          text PRIMARY KEY,
  player_id       text,
  currency        text,
  stake           bigint,      -- minor units of the currency
  win_amount      bigint,      -- minor units of the currency
  settled_at      timestamptz,
  usd_cents       bigint,      -- win_amount at the rate of the moment of processing; never recalculated
  in_tournament   boolean,     -- settled_at was within the tournament dates
  rolled_back_at  timestamptz,
  received_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bets_counted ON bets (player_id) WHERE in_tournament AND rolled_back_at IS NULL;

-- The total of each participant: a player with at least one counted bet.
-- It can always be rebuilt from bets.
CREATE TABLE player_scores (
  player_id    text COLLATE "C" PRIMARY KEY,
  usd_cents    bigint NOT NULL,
  last_win_at  timestamptz NOT NULL   -- 'infinity' when the player has not won anything
);
-- The order of places: more cents, then earlier, then player id.
CREATE INDEX player_scores_rank ON player_scores ((-usd_cents), last_win_at, player_id);
