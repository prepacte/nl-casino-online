'use strict';

function loadDotEnv() {
  const envFile = path.join(__dirname, '.env');
  if (!fs.existsSync(envFile)) return;
  for (const rawLine of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index < 1) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!Object.prototype.hasOwnProperty.call(process.env, key)) process.env[key] = value;
  }
}
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { CasinoBridgeClient } = require('./src/bridge-client');
loadDotEnv();

const ROOT = __dirname;
const PUBLIC_ROOT = path.join(ROOT, 'public');
const SESSION_COOKIE = 'nlcasino_online_session';
const OAUTH_STATE_COOKIE = 'nlcasino_online_oauth_state';
const SESSION_SECONDS = 12 * 60 * 60;
const OAUTH_STATE_TTL = 10 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const oauthStates = new Map();
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

class HttpError extends Error {
  constructor(status, message, code = 'REQUEST_FAILED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function base64url(value) { return Buffer.from(value).toString('base64url'); }
function hmac(payload, secret) { return crypto.createHmac('sha256', secret).update(payload).digest('base64url'); }

function createSessionToken(user, secret, now = Date.now()) {
  const payload = base64url(JSON.stringify({
    id: String(user.id),
    username: String(user.username || 'Discord user').slice(0, 64),
    globalName: String(user.global_name || user.globalName || user.username || 'Discord user').slice(0, 64),
    avatar: user.avatar ? String(user.avatar).slice(0, 128) : null,
    exp: Math.floor(now / 1000) + SESSION_SECONDS,
  }));
  return `${payload}.${hmac(payload, secret)}`;
}

function verifySessionToken(token, secret, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const provided = token.slice(dot + 1);
  const expected = hmac(payload, secret);
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed || !/^\d{17,20}$/.test(String(parsed.id))) return null;
    if (!Number.isInteger(parsed.exp) || parsed.exp <= Math.floor(now / 1000)) return null;
    return parsed;
  } catch { return null; }
}

function parseCookies(header = '') {
  const result = {};
  for (const piece of String(header).split(';')) {
    const index = piece.indexOf('=');
    if (index < 0) continue;
    const key = piece.slice(0, index).trim();
    const value = piece.slice(index + 1).trim();
    if (!key) continue;
    try { result[key] = decodeURIComponent(value); } catch { result[key] = value; }
  }
  return result;
}

function cookieOptions(secure, maxAge) {
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function sendJson(res, status, value, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(JSON.stringify(value));
}

function redirect(res, location, cookies = []) {
  const headers = { Location: location, 'Cache-Control': 'no-store' };
  if (cookies.length) headers['Set-Cookie'] = cookies;
  res.writeHead(302, headers);
  res.end();
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let bytes = 0;
    req.setEncoding('utf8');
    req.on('data', chunk => {
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'Požiadavka je príliš veľká.', 'BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); }
      catch { reject(new HttpError(400, 'Neplatné JSON telo požiadavky.', 'INVALID_JSON')); }
    });
    req.on('error', reject);
  });
}

function requireSameOrigin(req, baseUrl) {
  const origin = req.headers.origin;
  if (!origin) throw new HttpError(403, 'Chýba kontrola pôvodu požiadavky.', 'ORIGIN_REQUIRED');
  let received;
  try { received = new URL(origin).origin; }
  catch { throw new HttpError(403, 'Neplatný pôvod požiadavky.', 'INVALID_ORIGIN'); }
  if (received !== new URL(baseUrl).origin) throw new HttpError(403, 'Požiadavka prišla z nepovolenej stránky.', 'ORIGIN_MISMATCH');
}

function publicUser(session, profile) {
  const avatarUrl = session.avatar
    ? `https://cdn.discordapp.com/avatars/${session.id}/${session.avatar}.${String(session.avatar).startsWith('a_') ? 'gif' : 'png'}?size=128`
    : null;
  return {
    id: session.id,
    username: session.username,
    displayName: session.globalName || session.username,
    avatarUrl,
    balance: Number(profile.balance || 0),
    bankBalance: Number(profile.bankBalance || 0),
    wagered: Number(profile.wagered || 0),
    won: Number(profile.won || 0),
    biggestWin: Number(profile.biggestWin || 0),
  };
}

function getSession(req, secret) {
  const cookies = parseCookies(req.headers.cookie || '');
  return verifySessionToken(cookies[SESSION_COOKIE], secret);
}

function configFromEnv() {
  const cfg = {
    clientId: String(process.env.DISCORD_CLIENT_ID || '').trim(),
    clientSecret: String(process.env.DISCORD_CLIENT_SECRET || '').trim(),
    redirectUri: String(process.env.DISCORD_REDIRECT_URI || '').trim(),
    guildId: String(process.env.DISCORD_MAIN_GUILD_ID || '').trim(),
    baseUrl: String(process.env.WEB_BASE_URL || '').trim().replace(/\/$/, ''),
    sessionSecret: String(process.env.WEB_SESSION_SECRET || ''),
    port: Number(process.env.PORT || 3000),
    bridgeUrl: String(process.env.CASINO_BRIDGE_URL || '').trim(),
    bridgeSecret: String(process.env.CASINO_BRIDGE_SECRET || ''),
    bridgeTimeoutMs: Number(process.env.BRIDGE_TIMEOUT_MS || 8000),
  };
  if (!cfg.clientId || !cfg.clientSecret || !cfg.redirectUri || !cfg.guildId || !cfg.baseUrl) {
    throw new Error('Missing required Discord/WEB config. See .env.example.');
  }
  if (!/^\d{17,20}$/.test(cfg.guildId)) throw new Error('DISCORD_MAIN_GUILD_ID must be a valid Discord guild ID.');
  if (cfg.sessionSecret.length < 32) throw new Error('WEB_SESSION_SECRET must be at least 32 characters.');
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) throw new Error('Invalid PORT.');
  const base = new URL(cfg.baseUrl);
  const callback = new URL(cfg.redirectUri);
  if (base.pathname !== '/' || base.search || base.hash || base.username || base.password) {
    throw new Error('WEB_BASE_URL must contain only the site origin.');
  }
  if (callback.origin !== base.origin || callback.pathname !== '/auth/discord/callback' || callback.search || callback.hash) {
    throw new Error('DISCORD_REDIRECT_URI must be WEB_BASE_URL + /auth/discord/callback.');
  }
  if (process.env.NODE_ENV === 'production' && base.protocol !== 'https:') {
    throw new Error('Production requires an HTTPS WEB_BASE_URL.');
  }
  return cfg;
}

function createServer(config = configFromEnv(), bridge = null) {
  const casinoBridge = bridge || new CasinoBridgeClient({
    baseUrl: config.bridgeUrl,
    secret: config.bridgeSecret,
    timeoutMs: config.bridgeTimeoutMs,
  });
  const secureCookies = config.baseUrl.startsWith('https://');
  const catalog = [
    { id: 'blackjack', title: 'Blackjack', category: 'LIVE TABLE', description: 'Šesť balíčkov, Hit, Stand, Double, Split a Insurance.', playable: true, accent: 'gold' },
    { id: 'spin', title: 'Spin', category: 'SLOTS', description: 'Klasické valce, Wild, Scatter a Free Spins.', playable: false, accent: 'red' },
    { id: 'multiplay81', title: 'Multiplay 81', category: 'SLOTS', description: 'Ovocný automat so 4 valcami a 81 výhernými cestami.', playable: false, accent: 'gold' },
    { id: 'roulette', title: 'European Roulette', category: 'TABLE GAMES', description: 'Európske koleso 0–36 a klasické stávky.', playable: false, accent: 'gold' },
    { id: 'crash', title: 'Crash', category: 'INSTANT GAMES', description: 'Sleduj multiplikátor a vyber výhru včas.', playable: false, accent: 'red' },
    { id: 'coinflip', title: 'Coinflip', category: 'CLASSICS', description: 'Hlava alebo znak – jednoduchý súboj.', playable: false, accent: 'gold' },
    { id: 'doubleornothing', title: 'Double or Nothing', category: 'RISK GAMES', description: 'Zdvojnásobuj alebo vyber aktuálnu výhru.', playable: false, accent: 'red' },
    { id: 'scratch', title: 'Scratch Cards', category: 'INSTANT GAMES', description: 'Digitálne stieracie žreby.', playable: false, accent: 'gold' },
    { id: 'mines', title: 'Mines', category: 'INSTANT GAMES', description: 'Odhaľ bezpečné políčka a vyber výhru.', playable: false, accent: 'red' },
    { id: 'higherlower', title: 'Higher / Lower', category: 'CLASSICS', description: 'Uhádni, či bude ďalšia karta vyššia alebo nižšia.', playable: false, accent: 'gold' },
    { id: 'wheel', title: 'Wheel', category: 'ARCADE', description: 'Roztoč koleso šťastia.', playable: false, accent: 'red' },
    { id: 'dice', title: 'Dice', category: 'CLASSICS', description: 'Klasické kocky o NL Coins.', playable: false, accent: 'gold' },
    { id: 'jackpot', title: 'Jackpot', category: 'SPECIAL', description: 'Spoločný jackpot komunity.', playable: false, accent: 'red' },
  ];

  const server = http.createServer(async (req, res) => {
    const requestUrl = new URL(req.url || '/', config.baseUrl);
    const pathname = requestUrl.pathname;
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
      if (secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https://cdn.discordapp.com data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");

      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { status: 'ok', service: 'nl-casino-online', bridgeConfigured: true });
      }

      if (req.method === 'GET' && pathname === '/auth/discord') {
        const now = Date.now();
        for (const [storedState, expiresAt] of oauthStates) if (expiresAt <= now) oauthStates.delete(storedState);
        const state = crypto.randomBytes(24).toString('hex');
        oauthStates.set(state, now + OAUTH_STATE_TTL);
        const authorize = new URL('https://discord.com/oauth2/authorize');
        authorize.searchParams.set('client_id', config.clientId);
        authorize.searchParams.set('response_type', 'code');
        authorize.searchParams.set('redirect_uri', config.redirectUri);
        authorize.searchParams.set('scope', 'identify guilds');
        authorize.searchParams.set('state', state);
        const stateCookie = `${OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}; ${cookieOptions(secureCookies, 600)}`;
        return redirect(res, authorize.toString(), [stateCookie]);
      }

      if (req.method === 'GET' && pathname === '/auth/discord/callback') {
        const state = requestUrl.searchParams.get('state') || '';
        const code = requestUrl.searchParams.get('code') || '';
        const cookies = parseCookies(req.headers.cookie || '');
        const storedExpiry = oauthStates.get(state);
        oauthStates.delete(state);
        const clearState = `${OAUTH_STATE_COOKIE}=; ${cookieOptions(secureCookies, 0)}`;
        if (!state || !code || !storedExpiry || storedExpiry < Date.now() || cookies[OAUTH_STATE_COOKIE] !== state) {
          return redirect(res, '/?login=failed', [clearState]);
        }
        const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            grant_type: 'authorization_code',
            code,
            redirect_uri: config.redirectUri,
          }),
        });
        const tokenPayload = await tokenResponse.json().catch(() => ({}));
        if (!tokenResponse.ok || !tokenPayload.access_token) throw new HttpError(502, 'Discord prihlásenie sa nepodarilo overiť.', 'OAUTH_TOKEN_FAILED');

        const [profileResponse, guildsResponse] = await Promise.all([
          fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${tokenPayload.access_token}` } }),
          fetch('https://discord.com/api/users/@me/guilds', { headers: { Authorization: `Bearer ${tokenPayload.access_token}` } }),
        ]);
        const profile = await profileResponse.json().catch(() => ({}));
        const guilds = await guildsResponse.json().catch(() => []);
        if (!profileResponse.ok || !/^\d{17,20}$/.test(String(profile.id || ''))) throw new HttpError(502, 'Discord nevrátil platný profil.', 'OAUTH_PROFILE_FAILED');
        if (!guildsResponse.ok || !Array.isArray(guilds)) throw new HttpError(502, 'Nepodarilo sa overiť členstvo na Discord serveri.', 'OAUTH_GUILDS_FAILED');
        if (!guilds.some(guild => String(guild.id) === config.guildId)) return redirect(res, '/?login=not-member', [clearState]);

        const sessionToken = createSessionToken(profile, config.sessionSecret);
        const sessionCookie = `${SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; ${cookieOptions(secureCookies, SESSION_SECONDS)}`;
        // OAuth access/refresh tokens are intentionally not retained.
        return redirect(res, '/?login=success', [clearState, sessionCookie]);
      }

      if (req.method === 'GET' && pathname.startsWith('/api/')) {
        if (pathname === '/api/games') return sendJson(res, 200, { games: catalog });
        if (pathname === '/api/session') {
          const session = getSession(req, config.sessionSecret);
          if (!session) return sendJson(res, 200, { authenticated: false });
          const profile = await casinoBridge.getProfile(session.id);
          return sendJson(res, 200, { authenticated: true, user: publicUser(session, profile) });
        }
        if (pathname === '/api/blackjack/active') {
          const session = getSession(req, config.sessionSecret);
          if (!session) throw new HttpError(401, 'Najskôr sa prihlás cez Discord.', 'AUTH_REQUIRED');
          const active = await casinoBridge.getBlackjackActive(session.id);
          return sendJson(res, 200, active);
        }
        return sendJson(res, 404, { error: 'Endpoint sa nenašiel.' });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/')) {
        requireSameOrigin(req, config.baseUrl);
        if (pathname === '/api/logout') {
          const clear = `${SESSION_COOKIE}=; ${cookieOptions(secureCookies, 0)}`;
          return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clear });
        }
        const session = getSession(req, config.sessionSecret);
        if (!session) throw new HttpError(401, 'Najskôr sa prihlás cez Discord.', 'AUTH_REQUIRED');
        const body = await readJson(req);
        if (pathname === '/api/blackjack/start') {
          const wager = Number(body.wager);
          if (!Number.isSafeInteger(wager) || wager < 10) throw new HttpError(400, 'Minimálna stávka je 10 Coins.', 'INVALID_WAGER');
          return sendJson(res, 200, await casinoBridge.startBlackjack(session.id, wager));
        }
        if (pathname === '/api/blackjack/action') {
          const gameId = Number(body.gameId);
          const action = String(body.action || '');
          if (!Number.isSafeInteger(gameId) || gameId < 1) throw new HttpError(400, 'Neplatná Blackjack session.', 'INVALID_GAME_ID');
          if (!['hit', 'stand', 'double', 'split', 'insurance'].includes(action)) throw new HttpError(400, 'Neplatná akcia.', 'INVALID_ACTION');
          return sendJson(res, 200, await casinoBridge.blackjackAction(session.id, gameId, action));
        }
        return sendJson(res, 404, { error: 'Endpoint sa nenašiel.' });
      }

      const staticFiles = {
        '/': 'index.html',
        '/styles.css': 'styles.css',
        '/app.js': 'app.js',
        '/assets/dealer-hands.png': 'assets/dealer-hands.png',
      };
      if (req.method === 'GET' && staticFiles[pathname]) {
        const file = path.join(PUBLIC_ROOT, staticFiles[pathname]);
        if (!file.startsWith(PUBLIC_ROOT + path.sep) && file !== path.join(PUBLIC_ROOT, 'index.html')) {
          throw new HttpError(403, 'Nepovolená cesta.', 'PATH_FORBIDDEN');
        }
        const content = fs.readFileSync(file);
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
          'Cache-Control': pathname === '/' || pathname === '/app.js' || pathname === '/styles.css' ? 'no-cache' : 'public, max-age=3600',
        });
        return res.end(content);
      }
      return sendJson(res, 404, { error: 'Stránka sa nenašla.' });
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      const status = Number(error.status || 500);
      if (status >= 500) console.error('[NL ONLINE] Request failed:', error.stack || error);
      return sendJson(res, status, {
        error: status >= 500 && !error.code ? 'Interná chyba servera.' : error.message,
        code: error.code || 'INTERNAL_ERROR',
      });
    }
  });
  return server;
}

function main() {
  const config = configFromEnv();
  const server = createServer(config);
  server.listen(config.port, '0.0.0.0', () => {
    console.log(`[NL ONLINE] Listening on 0.0.0.0:${config.port}`);
    console.log(`[NL ONLINE] Base URL: ${config.baseUrl}`);
  });
  server.on('error', error => {
    console.error('[NL ONLINE] HTTP server error:', error);
    process.exitCode = 1;
  });
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    console.error(`[NL ONLINE] Startup failed: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { createServer, createSessionToken, verifySessionToken, configFromEnv };
