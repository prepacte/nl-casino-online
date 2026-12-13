# NL Casino Online v0.2.0

Samostatná webová aplikácia pre NL Casino. Web má vlastný Node.js proces, vlastný frontend, vlastný deploy a Discord OAuth2 prihlasovanie. Spoločný Coins balance a herné výsledky poskytuje existujúci NL Casino bot cez samostatný HMAC-authenticated private bridge.

## Rozdelenie systémov

```text
NL Casino Online (separate Railway service)
  ├─ Discord OAuth2 login
  ├─ Web UI / lobby
  ├─ Session cookies
  ├─ Blackjack web controls
  └─ HMAC-signed requests
             │ Railway Private Networking
             ▼
Existing NL Casino bot (existing Railway service)
  ├─ Discord.js client + membership checks
  ├─ Web Economy Bridge (private port 3031)
  ├─ Existing Blackjack engine
  └─ Existing casino.sqlite / users.balance
```

**Important:** the standalone web service does not contain a second wallet and does not open the bot's SQLite file. The existing bot stays the source of truth for Coins and game settlement. Only the Blackjack game is playable in this release; all other existing games appear in the lobby as planned integrations.

## Requirements

- Node.js 22 or newer.
- Existing NL Casino bot deployment and its persistent database volume.
- Discord application OAuth2 client ID and client secret.
- Both Railway services in the same Railway project and environment for private service-to-service networking.

## Local start

1. Copy `.env.example` to `.env` (the example defaults to `NODE_ENV=development` for local HTTP).
2. Fill in the Discord OAuth2 values and the private bot bridge URL/secret.
3. Set `WEB_BASE_URL` to the exact local origin, e.g. `http://localhost:3000`.
4. Set `DISCORD_REDIRECT_URI=http://localhost:3000/auth/discord/callback` and register that callback in Discord Developer Portal.
5. Run:

```powershell
npm start
```

The local web service listens on `PORT` (default 3000). A local bot bridge is required for wallet and blackjack APIs.

## Add the bridge to the existing bot

See `integration/discord-bot-bridge/README-SK.md`.

The PowerShell installer copies the bridge module to the existing bot and safely patches the first `clientReady` block. It creates a timestamped backup of `index.js` before modifying it.

Set these variables on the **existing bot service**:

```env
WEB_BRIDGE_ENABLED=true
WEB_BRIDGE_PORT=3031
WEB_BRIDGE_SECRET=<long-random-secret-at-least-32-characters>
```

Set these variables on the **new web service**:

```env
CASINO_BRIDGE_URL=http://YOUR-BOT-SERVICE.railway.internal:3031
CASINO_BRIDGE_SECRET=<the-same-secret-as-WEB_BRIDGE_SECRET>
```

Do not create a public Railway domain for the bot bridge. It should be reachable only through the private network.

## Discord OAuth2 setup

Use the same Discord application that owns the NL Casino bot. Add this exact redirect URI in Developer Portal → OAuth2 → Redirects:

```text
https://YOUR-WEB-DOMAIN/auth/discord/callback
```

The app requests `identify` and `guilds`; it verifies that the logged-in user belongs to `DISCORD_MAIN_GUILD_ID`. The bot bridge performs a second membership check before serving wallet or game requests.

## Railway deployment

1. Create a new GitHub repository named `nl-casino-online` and upload the contents of this folder.
2. In the existing Railway project/environment, create a new service from that GitHub repository.
3. Add all web-service variables from `.env.example` and set `NODE_ENV=production`.
4. Set `WEB_BASE_URL` to the final public domain and make the OAuth redirect URI match it exactly.
5. Generate a public domain only for the web service.
6. Configure the bridge private URL with the existing bot service's Railway private domain and port 3031.
7. Redeploy the existing bot after installing the bridge module and adding its three `WEB_BRIDGE_*` variables.
8. Check `https://YOUR-WEB-DOMAIN/health` and then test Discord login, shared balance, and a small virtual-coin Blackjack wager.

The web service should run as one replica in this release because OAuth state is held in process memory. The bot service also should run one active instance while using its current SQLite file.

## Security model

- Signed, HttpOnly, SameSite=Lax session cookie with a 12-hour expiry.
- OAuth state cookie and one-time state validation.
- Same-origin validation for web mutations.
- HMAC-SHA256 signed private bridge requests with timestamp, random nonce, replay protection, and constant-time signature comparison.
- Bridge verifies NL Discord guild membership before returning balance or accepting a wager.
- Server-side Blackjack engine owns all card draws, actions, wagers, and payouts.
- The dealer hole card is removed from the API payload until the round is finished.
- No localStorage wallet or client-side payout logic.
- Virtual NL Coins only; no real-money deposits or withdrawals.

## Tests

```powershell
npm test
npm run check
```

The tests cover session signing/expiry, bridge signatures and replay prevention, hidden dealer-card handling, unauthenticated API access, same-origin mutation checks, static delivery, and the game lobby catalog.

## Current release scope

- Discord OAuth2 and NL guild membership check.
- Shared profile and wallet read from existing Discord casino economy.
- Web Blackjack start, resume, hit, stand, double, split and insurance via the existing engine.
- Dealer hands asset, card dealing animation and card flip animation.
- Lobby cards for current NL Casino games, with non-Blackjack titles marked as coming soon.

Not included yet: web controls for Spin, Roulette, Crash, Coinflip, Double or Nothing, Scratch Cards, Mines, Higher/Lower, Wheel, Dice, Jackpot and Multiplay 81; live deployment; Discord OAuth credentials; Railway variables; production verification.
