# Torn Check API

Two GET endpoints for the Torn Check userscript. Needs the bot patch (it publishes `userscript_*` collections).

## Deploy (Vercel Hobby, free)
1. Push this folder to a new (private) GitHub repo. Import it at vercel.com -> Add New -> Project -> Deploy.
2. Settings -> Environment Variables:
   - `MONGODB_URI`  connection string of a READ-ONLY Atlas user
   - `MONGODB_DB`   the bot's database name (the bot's `MONGODB_DB`, default `torn_market`)
   - `SESSION_SECRET`  32+ random characters (e.g. `openssl rand -base64 48`)
3. Redeploy. Test: `https://<project>.vercel.app/api/offers` must answer `{"error":"missing_credentials"...}` (401).
4. Put `https://<project>.vercel.app/api` in `API_BASE` at the top of `torn-check.user.js`.

## Atlas user (Database Access -> Edit -> Specific Privileges)
`read` on exactly these collections of your database: `userscript_offers`, `userscript_meta`, `userscript_access`.
Nothing else (no balances, subscriptions or payments).

## Endpoints
- `GET /api/me`      header `x-torn-key` (login) or `x-tmc-token` -> plan, expiry, session token (12 h)
- `GET /api/offers`  header `x-tmc-token` -> offers allowed by the plan + scores of the locked ones
"# TornCheckAPI" 


## Histórico do userscript
- `GET /api/history?itemId=ID&days=7&price=lowestPrice` devolve até 240 amostras de `market_snapshots`.
- `days` é limitado a 3–30; métricas aceites: `lowestPrice`, `medianPrice`, `averagePrice`.
- O endpoint só é chamado ao expandir os detalhes de uma proposta; cache de 5 min por item/período.
- O índice existente `{ itemId: 1, collectedAt: -1 }` cobre esta consulta.
- `/api/offers` devolve no máximo 50 propostas.


## Planos
Tudo se define em `lib/plans.js`: Free sem histórico, alertas só em Economy/Prime, atualização mínima 90 s (Prime 45 s), histórico Economy 14 d / Prime 30 d.

## `GET /api/scan` (Prime) — personal scan

Returns the personal scan of the player in the token (written by the **Torn Scan** bot). Prime only (`403 prime_only` otherwise).
`{ active: false }` when the player has no open scan channel; otherwise `{ active: true, at, idleEndsAt, stale, total, offers: [...] }`
with the same offer format as `/api/offers`, scored with the player's own weights.

Database: by default `/api/scan` reads `scan_results` from the **same database** as the rest of the API (`MONGODB_URI` / `MONGODB_DB`),
so no extra variables are needed. Only if the scan bot uses a **separate** database, set BOTH (Vercel):

- `SCAN_MONGODB_URI` connection string of a **read-only** Atlas user on the scan bot's database
- `SCAN_MONGODB_DB` the scan bot's database name

The Atlas user used by the API needs `read` on `scan_results` (in the shared database, add that collection if its privileges are per collection). The only thing the API writes is the player's open/stop request (see below). The player is always taken from the signed token, never from the request.


### Quality offers and Auction House in `/api/scan`

Offers written by the scan bot's quality searches have `kind: 'quality'` and extra fields: `rarity` (`yellow|orange|red`), `uid`, `quality`, `dmg`, `acc`, `arm`,
`bonuses: [{ title, value }]`, `ref` and `refSource` (`history|live`), `discount`, `qualPct`, and for auctions `source: 'Auction'`, `ends` (ms), `bids`. They have no
`net`/`roi` (their score is informative). Optional filters: `?kind=quality|market`, `?rarity=orange`, `?source=Auction`. The response also has
`counts: { quality, auction }` (unfiltered). An offer disappears from the response as soon as the bot stops publishing it (listing sold or auction ended).
No new environment variables or Atlas privileges are needed.

## `POST /api/scan?action=open|stop` — start and stop the scan from the app

Same headers as `GET`. Answers `202 { request }`. The **Torn Scan** bot runs the request with the same code as `/scan`
(same machine, link and API key checks, same private channel). Then `GET /api/scan` returns `open` (true/false) and
`request: { action, status: 'pending'|'processing'|'done', ok, code, message, url }`.

Atlas privileges to add for the API user, on the scan bot's database:

- `scan_commands`: `find`, `insert`, `update`
- `scan_sessions`: `find`

## `GET /api/account` and `GET|POST /api/order` (items `plan:economy|prime`, `machine:1|2|3`)

`/account` returns the caller's balance, plan, Scan Machine and last 10 movements. It needs **read** access to
`balance_profiles`, `balance_ledger` and `scan_machines`.

`/order` only records a pending order in `app_orders`; the main bot confirms it by Discord DM and charges.
It needs **find, insert and update** on `app_orders`, and `ORDERS_ENABLED=1` (set it only after the bot is updated).


## `GET /api/rewards` and `POST /api/rewards?do=link|claim|checkin` — invite friends and daily streak

5 verified invites = 1 month of Prime. The API reads the progress and records the request in `app_invites`;
the main bot creates the invite link and grants the Prime (`src/invites/requests.js`).

Atlas privileges to add for the API user:

- `invite_stats`, `invites`, `invite_links`, `balance_profiles`, `app_streaks`: `find`
- `app_invites`: `find`, `insert`, `update`

### Missões

`GET /api/rewards` também devolve `missions`; `POST ?do=mission&id=...` pede o prémio ao bot.
`POST ?do=sales` com o header `x-torn-key` lê o log de vendas da semana (a key não é guardada).

Permissões Atlas a juntar: `app_missions` e `balance_ledger`: `find`; `app_sales`: `find`, `insert`, `update`.


## Aula diária
`/api/game`: o utilizador Atlas precisa de `read` em `market_snapshots` e `readWrite` em `app_lessons` e `app_scores`.

As perguntas só usam itens com vendas observadas nos últimos 7 dias. Precisa também de `read` em `market_sales` e `market_latest` (já usadas por `/api/item`).


## Picks pagos e algoritmo
- `GET|POST /api/swipe`: 10 cartas pagas por cada 24 h (a contar da primeira resposta da ronda). `waitMs` diz quando há mais.
- `GET /api/fingerprint?view=practice` e `POST ?mode=practice&a=ID:1,ID:0&more=1`: treino sem limite e sem pagamento. Um pedido traz 40 cartas; as respostas vão em grupos.

Permissões Atlas: `app_swipe_config`, `app_swipe_pool`, `app_fingerprints`: `find`; `app_swipes`: `find`, `insert`; `app_swipe_decks`, `app_ideals`: `find`, `insert`, `update`.

O bot tem de pagar no máximo 10 respostas por `day` (`PER_DAY = 10` em `src/interest/rules.js`).

### Perfil de preferências
`ideal.v` diz, por traço (`lib/profile.js`), para que lado o jogador puxa (-100 a +100), comparando o que aceitou com o que recusou.

### Dados guardados por jogador
Um documento em `app_ideals` (`lib/store.js`): respostas em 2 bytes cada (máx. 300, ~600 bytes), perfil manual em 9 bytes, definições só se mudadas.
