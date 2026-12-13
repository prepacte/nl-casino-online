# NL Casino Online – návod (samostatný projekt)

Tento ZIP je **samostatná webová aplikácia**. Neinštaluje sa do priečinka Discord bota. V existujúcom botovi sa inštaluje iba malý súkromný bridge, ktorý odovzdáva webu dáta o Coins a vykonáva herné operácie cez existujúcu SQLite databázu a Blackjack engine.

## A. Priprav nový projekt

1. Rozbaľ `NL-CASINO-ONLINE-v0.2.0.zip`.
2. Nahraj obsah priečinka na GitHub do nového repozitára `nl-casino-online`.
3. Vytvor novú Railway službu z tohto repozitára.
4. V novej webovej službe nastav premenné podľa `.env.example`.

Web potrebuje vlastnú verejnú doménu. Existujúci bot si ponechá svoju pôvodnú doménu a databázu.

## B. Zapoj bridge do existujúceho NL Casino bota

V PowerShelli spusti:

```powershell
powershell -ExecutionPolicy Bypass -File .\integration\discord-bot-bridge\APPLY-BOT-BRIDGE.ps1 -BotRoot "C:\Users\TVOJ_USER\Desktop\NL-CASINO-RAILWAY"
```

Nahraď cestu skutočným umiestnením svojho existujúceho bot projektu. Skript:

- vytvorí zálohu `index.js`,
- skopíruje `webEconomyBridge.js` do `src/systems`,
- pridá spustenie bridge do `clientReady`.

Potom commitni zmenu a redeployni existujúcu bot službu.

## C. Premenné v Railway

### Existujúca služba NL Casino bot

```env
WEB_BRIDGE_ENABLED=true
WEB_BRIDGE_PORT=3031
WEB_BRIDGE_SECRET=dlhy_nahodny_tajny_kluc_minimalne_32_znakov
```

### Nová samostatná služba NL Casino Online

```env
NODE_ENV=production
PORT=3000
WEB_BASE_URL=https://TVOJA-WEB-DOMENA
DISCORD_CLIENT_ID=ID_DISCORD_APPLICATION
DISCORD_CLIENT_SECRET=DISCORD_CLIENT_SECRET
DISCORD_REDIRECT_URI=https://TVOJA-WEB-DOMENA/auth/discord/callback
DISCORD_MAIN_GUILD_ID=1433040077721829518
WEB_SESSION_SECRET=iny_dlhy_nahodny_tajny_kluc
CASINO_BRIDGE_URL=http://NAZOV-BOT-SLUZBY.railway.internal:3031
CASINO_BRIDGE_SECRET=rovnaky_kluc_ako_WEB_BRIDGE_SECRET
BRIDGE_TIMEOUT_MS=8000
```

`WEB_BRIDGE_SECRET` a `CASINO_BRIDGE_SECRET` musia byť rovnaké. `WEB_SESSION_SECRET` musí byť iný kľúč. Všetky tajné hodnoty majú zostať iba v Railway Variables, nie v GitHub repozitári.

## D. Discord Developer Portal

V Discord Developer Portal otvor aplikáciu, ktorá patrí NL Casino botovi. V OAuth2 → Redirects pridaj:

```text
https://TVOJA-WEB-DOMENA/auth/discord/callback
```

Použi presne rovnakú adresu ako `DISCORD_REDIRECT_URI` v Railway.

## E. Railway Private Networking

Obe služby musia byť v rovnakom Railway projekte a prostredí.

V `CASINO_BRIDGE_URL` použi private domain existujúcej bot služby, napríklad:

```text
http://nl-casino-bot.railway.internal:3031
```

Bot bridge nevystavuj cez verejnú doménu. Verejná má byť iba webová služba.

## F. Prvé otestovanie

1. Otvor `https://TVOJA-WEB-DOMENA/health`; očakáva sa stav `ok`.
2. Klikni Prihlásiť cez Discord.
3. Použi účet, ktorý je členom hlavného NL Discord servera.
4. Over, že web zobrazuje rovnaký balance ako `/balance` na Discorde.
5. Otestuj Blackjack malou virtuálnou stávkou.
6. Over, že výsledný balance je rovnaký na webe aj v Discorde.

## Čo je v tejto verzii skutočne funkčné

- samostatná webová aplikácia a server,
- Discord OAuth2 a overenie NL guild membership,
- spoločné čítanie Coins balance cez pôvodný bot backend,
- Blackjack ovládaný cez pôvodný serverový engine,
- animované rozdávanie/otáčanie kariet a realistický asset rúk dealerky,
- herné lobby s ďalšími NL hrami označenými ako pripravované.

Ostatné hry zatiaľ ešte nemajú webové herné endpointy. Toto je prvý samostatný release, nie hotová produkčná platforma.
