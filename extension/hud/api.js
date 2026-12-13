/*
 * The HUD's client for the snitchx API, storing session state in
 * chrome.storage.local so every tab's HUD shares one session.
 *
 * The extension signs in as its own browser session (email + 6-digit code,
 * or 1-click pairing from snitchx.io). Tokens rotate (POST /v1/auth/refresh);
 * presenting a rotated token ends the session, so refresh runs under an
 * exclusive lock shared across HUD frames and re-reads stored state first.
 *
 * Every call resolves to the API response shape or throws an ApiError
 * carrying the server's error code ("upgrade_required", "rate_limited", ...).
 */
import { API_BASE } from "./config.js";

export { API_BASE };
export const WS_URL = `${API_BASE.replace(/^http/, "ws")}/v1/ws`;

const SESSION_KEY = "sx.session";
const DEVICE_KEY = "sx.device";
const UNLOCKED_KEY = "sx.unlocked";
const SHARED_SHELF_KEY = "sx.sharedShelf";
const SHARED_KOL_KEY = "sx.sharedKols";
const SHARED_LIGHT_KEY = "sx.sharedLight";
const REFRESH_LOCK = "snitchx-hud-refresh";
const REFRESH_WINDOW_MS = 24 * 3600 * 1000;
const MAX_READ_CACHE = 128;
const MAX_IN_FLIGHT_READS = 64;
const READ_CACHE_TTL_MS = 5_000;
const SHELF_SHARED_TTL_MS = 90_000;
const MAX_SHARED_SHELF = 250;
const KOL_SHARED_TTL_MS = 600_000;
const MAX_SHARED_KOLS = 2_500;
const LIGHT_SHARED_TTL_MS = 20_000;
const MAX_SHARED_LIGHT = 120;
const CLIENT_VERSION = "0.1.1";
const CLIENT_HEADER = `extension/${CLIENT_VERSION}`;

const store = chrome.storage.local;
const sessionStore = chrome.storage?.session ?? null;
const hotStore = sessionStore ?? store;
const hotAreaName = sessionStore ? "session" : "local";
const cache = { session: null, device: null, unlocked: null };
const sessionListeners = new Set();
const shelfListeners = new Set();
const kolListeners = new Set();
let sharedShelf = { accountId: null, fetchedAtMs: 0, items: [] };
let sharedKols = { accountId: null, fetchedAtMs: 0, version: "", items: [] };
const sharedLight = new Map(); // mint -> { item, expiresAtMs }
let sharedSolUsd = 0;
let sharedLightSaveTimer = 0;
// bounded 128-entry LRU read memo cache (5s TTL) + bounded 64-entry in-flight request coalescing
const readCache = new Map();
const inFlightReads = new Map();
let readCacheGen = 0;

function clearReadCaches() {
  readCacheGen += 1;
  readCache.clear();
  inFlightReads.clear();
  sharedLight.clear();
  sharedShelf = { accountId: null, fetchedAtMs: 0, items: [] };
  sharedKols = { accountId: null, fetchedAtMs: 0, version: "", items: [] };
}

function hydrateSharedLightRaw(raw) {
  if (!raw || typeof raw !== "object") return;
  if (typeof raw.solUsdPrice === "number" && raw.solUsdPrice > 0) sharedSolUsd = raw.solUsdPrice;
  const now = Date.now();
  const entries = Array.isArray(raw.entries) ? raw.entries : [];
  for (const pair of entries) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [mint, val] = pair;
    if (typeof mint === "string" && val?.item && typeof val.expiresAtMs === "number" && val.expiresAtMs > now) {
      if (sharedLight.size >= MAX_SHARED_LIGHT) {
        const oldest = sharedLight.keys().next().value;
        if (oldest !== undefined) sharedLight.delete(oldest);
      }
      sharedLight.set(mint, val);
    }
  }
}

function scheduleSharedLightPersist() {
  if (!sessionStore || sharedLightSaveTimer) return;
  sharedLightSaveTimer = setTimeout(() => {
    sharedLightSaveTimer = 0;
    const now = Date.now();
    const fresh = [];
    for (const [m, v] of sharedLight.entries()) {
      if (v.expiresAtMs > now) fresh.push([m, v]);
      else sharedLight.delete(m);
    }
    sessionStore.set({
      [SHARED_LIGHT_KEY]: { entries: fresh.slice(-MAX_SHARED_LIGHT), solUsdPrice: sharedSolUsd },
    }).catch((err) => { void err; });
  }, 250);
}

function cacheSharedLightItems(items, solUsdPrice) {
  if (typeof solUsdPrice === "number" && solUsdPrice > 0) sharedSolUsd = solUsdPrice;
  if (!Array.isArray(items) || !items.length) return;
  const now = Date.now();
  let dirty = false;
  for (const item of items) {
    if (!item?.mint) continue;
    if (item.known !== true && item.notLaunchpadToken !== true) continue;
    if (item.unrollPending === true || item.coverage === "retry_pending" || item.coverage === "partial") continue;
    if (sharedLight.has(item.mint)) sharedLight.delete(item.mint);
    else if (sharedLight.size >= MAX_SHARED_LIGHT) {
      const oldest = sharedLight.keys().next().value;
      if (oldest !== undefined) sharedLight.delete(oldest);
    }
    sharedLight.set(item.mint, { item, expiresAtMs: now + LIGHT_SHARED_TTL_MS });
    dirty = true;
  }
  if (dirty) scheduleSharedLightPersist();
}

export function peekLightCached(mint) {
  if (!mint) return null;
  const entry = sharedLight.get(mint);
  if (!entry) return null;
  if (entry.expiresAtMs <= Date.now()) {
    sharedLight.delete(mint);
    return null;
  }
  return entry.item;
}

export const peekSolUsdCached = () => sharedSolUsd || 0;

export function getSharedShelf({ maxAgeMs = SHELF_SHARED_TTL_MS } = {}) {
  const acct = getSession()?.accountId ?? null;
  if (!acct || sharedShelf.accountId !== acct) return null;
  if (!sharedShelf.items.length || sharedShelf.fetchedAtMs <= 0 || Date.now() - sharedShelf.fetchedAtMs > maxAgeMs) return null;
  return sharedShelf.items;
}

export function saveSharedShelf(items, { fullCatalog = false } = {}) {
  const acct = getSession()?.accountId ?? null;
  if (!acct || !Array.isArray(items) || !items.length) return;
  const sameAcct = sharedShelf.accountId === acct;
  const base = sameAcct ? sharedShelf.items : [];
  const byPk = new Map();
  for (const it of base) if (it?.pubkey) byPk.set(it.pubkey, it);
  for (const it of items) if (it?.pubkey) byPk.set(it.pubkey, it);
  const merged = [...byPk.values()].slice(-MAX_SHARED_SHELF);
  // Only mark the shared catalog TTL fresh on a genuine full-catalog fetch so partial
  // lookupWallets merges never suppress loading the full catalog across tabs.
  const fetchedAtMs = fullCatalog
    ? Date.now()
    : sameAcct
      ? sharedShelf.fetchedAtMs
      : 0;
  sharedShelf = { accountId: acct, fetchedAtMs, items: merged };
  hotStore.set({ [SHARED_SHELF_KEY]: sharedShelf }).catch((err) => { void err; });
}

export function onSharedShelf(fn) {
  shelfListeners.add(fn);
  return () => shelfListeners.delete(fn);
}

export function getSharedKols({ maxAgeMs = KOL_SHARED_TTL_MS } = {}) {
  const acct = getSession()?.accountId ?? null;
  if (!acct || sharedKols.accountId !== acct) return null;
  if (!sharedKols.items.length || sharedKols.fetchedAtMs <= 0 || Date.now() - sharedKols.fetchedAtMs > maxAgeMs) return null;
  return sharedKols.items;
}

export function saveSharedKols(items, { version = "", fullMap = false } = {}) {
  const acct = getSession()?.accountId ?? null;
  if (!acct || !Array.isArray(items) || !items.length) return;
  const sameAcct = sharedKols.accountId === acct;
  const base = !fullMap && sameAcct ? sharedKols.items : [];
  const byPk = new Map();
  for (const it of base) if (it?.pubkey) byPk.set(it.pubkey, it);
  for (const it of items) if (it?.pubkey) byPk.set(it.pubkey, it);
  const merged = [...byPk.values()].slice(-MAX_SHARED_KOLS);
  // Only stamp full-map freshness when saving the full /v1/kols/wallet-map snapshot;
  // partial lookupWallets results merge into items without poisoning the 10-minute TTL.
  const fetchedAtMs = fullMap
    ? Date.now()
    : sameAcct
      ? sharedKols.fetchedAtMs
      : 0;
  const nextVersion = version || (sameAcct ? sharedKols.version : "");
  sharedKols = { accountId: acct, fetchedAtMs, version: nextVersion, fullMap: Boolean(fullMap), items: merged };
  hotStore.set({ [SHARED_KOL_KEY]: sharedKols }).catch((err) => { void err; });
}

export function onSharedKols(fn) {
  kolListeners.add(fn);
  return () => kolListeners.delete(fn);
}

function readCacheGet(key) {
  const entry = readCache.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= Date.now()) {
    readCache.delete(key);
    return null;
  }
  readCache.delete(key);
  readCache.set(key, entry);
  return entry.value;
}

function readCacheSet(key, value, mints) {
  readCache.delete(key);
  if (readCache.size >= MAX_READ_CACHE) {
    const oldest = readCache.keys().next().value;
    if (oldest !== undefined) readCache.delete(oldest);
  }
  readCache.set(key, { value, expiresAtMs: Date.now() + READ_CACHE_TTL_MS, mints });
}

export function invalidateMintCache(mint) {
  readCacheGen += 1;
  if (!mint) {
    readCache.clear();
    sharedLight.clear();
    return;
  }
  sharedLight.delete(mint);
  for (const [k, entry] of readCache) {
    if (entry.mints.has(mint)) readCache.delete(k);
  }
}

function isCacheableLightResponse(res) {
  if (!res || !Array.isArray(res.items)) return false;
  for (const item of res.items) {
    if (!item || item.notLaunchpadToken === true) continue;
    if (item.known === false || item.unrollPending === true || item.coverage === "retry_pending" || item.coverage === "partial") {
      return false;
    }
  }
  return true;
}

async function coalescedRead(key, mints, fetcher, signal, shouldCache = () => true) {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const hit = readCacheGet(key);
  if (hit !== null) return hit;
  let p = inFlightReads.get(key);
  if (!p) {
    const gen = readCacheGen;
    if (inFlightReads.size >= MAX_IN_FLIGHT_READS) {
      const oldest = inFlightReads.keys().next().value;
      if (oldest !== undefined) inFlightReads.delete(oldest);
    }
    const created = Promise.resolve()
      .then(fetcher)
      .then((res) => {
        if (gen === readCacheGen && shouldCache(res)) {
          const mintSet = new Set(mints);
          if (res?.primaryMint) mintSet.add(res.primaryMint);
          if (Array.isArray(res?.items)) {
            for (const item of res.items) if (item?.mint) mintSet.add(item.mint);
          }
          readCacheSet(key, res, mintSet);
        }
        return res;
      })
      .finally(() => {
        if (inFlightReads.get(key) === created) inFlightReads.delete(key);
      });
    p = created;
    inFlightReads.set(key, created);
  }
  return p;
}

/** Load what this browser keeps. Call once before anything else. */
export async function init() {
  const [got, hotGot] = await Promise.all([
    store.get([SESSION_KEY, DEVICE_KEY, UNLOCKED_KEY]).catch(() => ({})),
    hotStore.get([SHARED_SHELF_KEY, SHARED_KOL_KEY, SHARED_LIGHT_KEY]).catch(() => ({})),
  ]);
  cache.session = got[SESSION_KEY] ?? null;
  cache.device = got[DEVICE_KEY] ?? null;
  cache.unlocked = got[UNLOCKED_KEY] ?? null;
  const savedShelf = hotGot?.[SHARED_SHELF_KEY];
  if (savedShelf && Array.isArray(savedShelf.items)) {
    sharedShelf = {
      accountId: savedShelf.accountId ?? null,
      fetchedAtMs: Number(savedShelf.fetchedAtMs) || 0,
      items: savedShelf.items.slice(-MAX_SHARED_SHELF),
    };
  }
  const savedKols = hotGot?.[SHARED_KOL_KEY];
  if (savedKols && Array.isArray(savedKols.items)) {
    sharedKols = {
      accountId: savedKols.accountId ?? null,
      fetchedAtMs: Number(savedKols.fetchedAtMs) || 0,
      version: String(savedKols.version ?? ""),
      items: savedKols.items.slice(-MAX_SHARED_KOLS),
    };
  }
  if (sessionStore && hotGot?.[SHARED_LIGHT_KEY]) {
    hydrateSharedLightRaw(hotGot[SHARED_LIGHT_KEY]);
  }
  if (!cache.device) {
    cache.device = `ext-${crypto.randomUUID()}`;
    await store.set({ [DEVICE_KEY]: cache.device }).catch(() => {});
  }
  // Another tab's HUD signed in, rotated the token, signed out, or refreshed shared hot cache.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === hotAreaName && changes[SHARED_SHELF_KEY]?.newValue) {
      const next = changes[SHARED_SHELF_KEY].newValue;
      if (next && Array.isArray(next.items)) {
        sharedShelf = {
          accountId: next.accountId ?? null,
          fetchedAtMs: Number(next.fetchedAtMs) || 0,
          items: next.items.slice(-MAX_SHARED_SHELF),
        };
        if (sharedShelf.accountId === (getSession()?.accountId ?? null)) {
          for (const fn of shelfListeners) fn(sharedShelf.items);
        }
      }
    }
    if (area === hotAreaName && changes[SHARED_KOL_KEY]?.newValue) {
      const next = changes[SHARED_KOL_KEY].newValue;
      if (next && Array.isArray(next.items)) {
        sharedKols = {
          accountId: next.accountId ?? null,
          fetchedAtMs: Number(next.fetchedAtMs) || 0,
          version: String(next.version ?? ""),
          fullMap: Boolean(next.fullMap),
          items: next.items.slice(-MAX_SHARED_KOLS),
        };
        if (sharedKols.accountId === (getSession()?.accountId ?? null)) {
          for (const fn of kolListeners) fn(sharedKols.items, { replace: Boolean(sharedKols.fullMap) });
        }
      }
    }
    if (sessionStore && area === "session" && changes[SHARED_LIGHT_KEY]?.newValue) {
      hydrateSharedLightRaw(changes[SHARED_LIGHT_KEY].newValue);
    }
    if (area !== "local") return;
    if (changes[SESSION_KEY]) {
      const before = Boolean(getSession());
      cache.session = changes[SESSION_KEY].newValue ?? null;
      const after = Boolean(getSession());
      if (before !== after) {
        clearReadCaches();
        for (const fn of sessionListeners) fn(after);
      }
    }
    if (changes[UNLOCKED_KEY]) cache.unlocked = changes[UNLOCKED_KEY].newValue ?? null;
  });
}

/** Called with true / false when this browser signs in or out (in any tab). */
export function onSessionChange(fn) {
  sessionListeners.add(fn);
  return () => sessionListeners.delete(fn);
}

/* ---------- This browser ---------- */

export const deviceId = () => cache.device;

/** "Chrome extension on Windows", as the device name the account sees. */
export function deviceGuess() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Brave/.test(ua) ? "Brave" : "Chrome";
  const os = /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "this computer";
  return `${browser} extension on ${os}`;
}

/* ---------- The stored session ---------- */

/** The session, or null when there is none or it has expired. */
export function getSession() {
  const s = cache.session;
  if (!s?.accessToken || typeof s.expiresAtMs !== "number" || s.expiresAtMs <= Date.now()) return null;
  return s;
}

async function saveSession(tokens, extra = {}) {
  const prev = getSession();
  const s = { ...prev, ...tokens, deviceLabel: extra.deviceLabel ?? prev?.deviceLabel ?? deviceGuess(), via: "extension" };
  cache.session = s;
  if (prev?.accountId !== s.accountId) clearReadCaches();
  await store.set({ [SESSION_KEY]: s }).catch(() => {});
  return s;
}

/** Forget the session here (the device keeps its slot until it is removed). */
export async function forgetSession() {
  cache.session = null;
  clearReadCaches();
  await store.remove(SESSION_KEY).catch(() => {});
}

async function rereadSession() {
  const got = await store.get(SESSION_KEY).catch(() => ({}));
  cache.session = got[SESSION_KEY] ?? null;
  return getSession();
}

/* ---------- Requests ---------- */

export class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const signedOutListeners = new Set();
/** Called when the server says the session is gone (expired, removed, rotated away). */
export function onSignedOut(fn) {
  signedOutListeners.add(fn);
  return () => signedOutListeners.delete(fn);
}

async function call(path, { method = "GET", body, token, signal, headers, allowNotModified = false } = {}) {
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        accept: "application/json",
        "x-snitchx-client": CLIENT_HEADER,
        ...(body ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(headers ?? {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new ApiError(0, "network", "Could not reach snitchx. Check your connection and try again.");
  }
  if (allowNotModified && res.status === 304) {
    return { notModified: true };
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const { error, message, ...details } = data ?? {};
    throw new ApiError(res.status, error ?? `http_${res.status}`, message ?? "", details);
  }
  return data;
}

const withSharedLock = (run) =>
  navigator.locks?.request ? navigator.locks.request(REFRESH_LOCK, { mode: "shared" }, run) : run();
const withExclusiveLock = (run) =>
  navigator.locks?.request ? navigator.locks.request(REFRESH_LOCK, { mode: "exclusive" }, run) : run();

async function requestBgRefresh(force) {
  if (typeof chrome?.runtime?.sendMessage === "function") {
    const res = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          {
            sx: "bgRefresh",
            apiBase: API_BASE,
            clientHeader: CLIENT_HEADER,
            force: Boolean(force),
            refreshWindowMs: REFRESH_WINDOW_MS,
          },
          (reply) => {
            if (chrome.runtime.lastError || !reply) resolve(null);
            else resolve(reply);
          },
        );
      } catch (err) {
        void err;
        resolve(null);
      }
    });
    if (res) {
      if (!res.ok) {
        if (res.status === 401) {
          await rereadSession();
          if (!getSession()) {
            for (const fn of signedOutListeners) fn(res.code || "invalid_session");
          }
        }
        throw new ApiError(res.status || 0, res.code || "refresh_failed", res.message || "");
      }
      cache.session = res.session ?? null;
      return getSession();
    }
  }
  return withExclusiveLock(async () => {
    const s = await rereadSession();
    if (!s) return null;
    if (!force && s.expiresAtMs - Date.now() > REFRESH_WINDOW_MS) return s;
    return saveSession(await call("/v1/auth/refresh", { method: "POST", token: s.accessToken }));
  });
}

/** Rotate the token when it is within a day of expiring (serialized in background.js). */
export function refreshIfDue() {
  return requestBgRefresh(false);
}

/** Rotate now (serialized in background.js). */
export function refreshNow() {
  return requestBgRefresh(true);
}

/** Ensure the stored session is fresh before opening WS or running requests. */
export async function ensureFreshSession() {
  const cur = (await rereadSession()) ?? getSession();
  if (!cur) return null;
  if (cur.expiresAtMs - Date.now() <= REFRESH_WINDOW_MS) {
    return (await refreshIfDue().catch(() => rereadSession())) ?? getSession();
  }
  return cur;
}

/** Read the latest non-rotating access token under the shared refresh lock (for WS auth on open). */
export async function getFreshTokenLocked() {
  await ensureFreshSession().catch(() => null);
  return withSharedLock(async () => ((await rereadSession()) ?? getSession())?.accessToken ?? null);
}

async function authed(path, opts = {}) {
  const pre = getSession();
  if (pre && pre.expiresAtMs - Date.now() <= REFRESH_WINDOW_MS) {
    await refreshIfDue().catch(() => getSession());
  }
  let usedToken = null;
  try {
    return await withSharedLock(async () => {
      const s = (await rereadSession()) ?? getSession();
      if (!s) {
        for (const fn of signedOutListeners) fn("missing");
        throw new ApiError(401, "invalid_session", "Sign in to continue.");
      }
      usedToken = s.accessToken;
      return call(path, { ...opts, token: s.accessToken });
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && usedToken !== null) {
      // Another tab may have rotated the token a moment ago: only end the session if the stored one is this one.
      const now = await rereadSession();
      if (now && now.accessToken !== usedToken) {
        return withSharedLock(async () => {
          const latest = (await rereadSession()) ?? getSession();
          if (!latest) throw err;
          return call(path, { ...opts, token: latest.accessToken });
        });
      }
      await forgetSession();
      for (const fn of signedOutListeners) fn(err.code);
    }
    throw err;
  }
}

/* ---------- Sign in ---------- */

/** Send a 6-digit code: AuthOtpRequestResponse. */
export const requestCode = ({ email, inviteCode }) =>
  call("/v1/auth/otp/request", { method: "POST", body: { email: email.trim(), ...(inviteCode ? { inviteCode } : {}) } });

/** Check the code; signs this extension in and resolves to the stored session. */
export async function verifyCode({ email, code, challengeId }) {
  const label = deviceGuess();
  const cid = challengeId && challengeId !== "00000000-0000-0000-0000-000000000000" ? challengeId : undefined;
  const makeBody = (id) => ({
    email: email.trim(),
    code,
    deviceFingerprint: deviceId(),
    deviceLabel: label,
    clientKind: "extension",
    clientVersion: CLIENT_VERSION,
    ...(id ? { challengeId: id } : {}),
  });
  let tokens;
  try {
    tokens = await call("/v1/auth/otp/verify", { method: "POST", body: makeBody(cid) });
  } catch (err) {
    if (cid && err instanceof ApiError && err.code === "invalid_or_expired_otp") {
      tokens = await call("/v1/auth/otp/verify", { method: "POST", body: makeBody(undefined) });
    } else {
      throw err;
    }
  }
  const s = await saveSession(tokens, { deviceLabel: label });
  for (const fn of sessionListeners) fn(true);
  return s;
}

/** Sign in with email + password (owner accounts with password protection enabled). */
export async function loginPassword({ email, password }) {
  const label = deviceGuess();
  const tokens = await call("/v1/auth/password/login", {
    method: "POST",
    body: {
      email: email.trim(),
      password,
      deviceFingerprint: deviceId(),
      deviceLabel: label,
      clientKind: "extension",
      clientVersion: CLIENT_VERSION,
    },
  });
  const s = await saveSession(tokens, { deviceLabel: label });
  for (const fn of sessionListeners) fn(true);
  return s;
}

/** Exchange a one-time web pairing code (`sxh_...`) for an extension session. */
export async function exchangeHandoff({ handoffCode, codeVerifier }) {
  const label = deviceGuess();
  const tokens = await call("/v1/auth/extension/exchange", {
    method: "POST",
    body: {
      handoffCode: handoffCode.trim(),
      ...(codeVerifier ? { codeVerifier } : {}),
      deviceFingerprint: deviceId(),
      deviceLabel: label,
      clientVersion: CLIENT_VERSION,
    },
  });
  const s = await saveSession(tokens, { deviceLabel: label });
  for (const fn of sessionListeners) fn(true);
  return s;
}

export async function signOut() {
  try { await authed("/v1/auth/logout", { method: "POST" }); } catch { /* signed out here either way */ }
  await forgetSession();
  await clearUnlocked();
  for (const fn of sessionListeners) fn(false);
}

/* ---------- Account ---------- */

/** AccountProfileResponse (plan, quota, devices, referral summary). */
export const me = () => authed("/v1/auth/me");
/** ExtensionBootstrapResponse: profile + today's unlocks + deploys snapshot in 1 RTT. */
export async function bootstrap() {
  const res = await authed("/v1/extension/bootstrap");
  if (Array.isArray(res?.unlockedToday)) await mergeUnlockedItems(res.unlockedToday);
  return res;
}
export const removeDevice = (sessionId) => authed(`/v1/auth/devices/${encodeURIComponent(sessionId)}/revoke`, { method: "POST" });
/** PlanConfig[] (public). */
export const plans = async () => (await call("/v1/billing/plans"))?.plans ?? [];

/* ---------- Scans ---------- */

/** ScanLightBatch for up to 50 mints (sends Bearer token when signed in for per-account rate limits). */
export async function scanLight(mints, signal) {
  const list = Array.isArray(mints) ? mints : [];
  const acctKey = getSession()?.accountId ?? "anon";
  const key = `light:${acctKey}:${list.join(",")}`;
  const res = await coalescedRead(
    key,
    list,
    () => {
      const s = getSession();
      return s
        ? authed("/v1/scan/light", { method: "POST", body: { mints: list } })
        : call("/v1/scan/light", { method: "POST", body: { mints: list } });
    },
    signal,
    isCacheableLightResponse,
  );
  cacheSharedLightItems(res?.items, res?.solUsdPrice);
  return res;
}

/** ExtensionContextResolveResponse: filters non-mints, ranks primary mint, hydrates unlocked verdicts in 1 RTT. */
export async function resolveContext({ candidates, explicitMint, host, url, symbolHint } = {}, signal) {
  const list = Array.isArray(candidates) ? candidates : [];
  const body = {
    candidates: list,
    ...(explicitMint ? { explicitMint } : {}),
    ...(host ? { host } : {}),
    ...(url ? { url } : {}),
    ...(symbolHint ? { symbolHint } : {}),
  };
  const acctKey = getSession()?.accountId ?? "anon";
  const key = `resolve:${acctKey}:${host ?? ""}:${url ?? ""}:${explicitMint ?? ""}:${symbolHint ?? ""}:${list.join(",")}`;
  const res = await coalescedRead(
    key,
    list,
    () => {
      const s = getSession();
      return s
        ? authed("/v1/extension/resolve", { method: "POST", body })
        : call("/v1/extension/resolve", { method: "POST", body });
    },
    signal,
    isCacheableLightResponse,
  );
  cacheSharedLightItems(res?.items, res?.unlockedVerdict?.solUsdPrice);
  if (res?.unlockedVerdict?.mint) await rememberUnlocked(res.unlockedVerdict);
  return res;
}

/** ScanFullVerdict (Pro and Apex). Re-opening a coin unlocked today is free. */
export async function scanFull(mint, { cold = false } = {}) {
  invalidateMintCache(mint);
  const v = await authed("/v1/scan/full", { method: "POST", body: { mint, ...(cold ? { triggerColdScan: true } : {}) } });
  invalidateMintCache(mint);
  if (v?.mint && v.coverage !== "cold_requires_pro" && !v.notLaunchpadToken) await rememberUnlocked(v);
  return v;
}

/** PublicDeploysSnapshot: the public launch feed. */
export const deploysLive = (signal) => call("/public/deploys-live.json", { signal });

/* ---------- Wallets ---------- */

/** UserWalletsSnapshot (Pro and Apex). */
export function walletsCatalog(params = {}, signal) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "" || v === false) continue;
    qs.set(k, String(v));
  }
  const q = qs.toString();
  return authed(`/v1/wallets${q ? `?${q}` : ""}`, { signal });
}

/** UserWalletsLookupResponse: batched exact lookup of up to 100 base58 wallet pubkeys (Pro/Apex). */
export function lookupWallets(pubkeys, signal) {
  const list = Array.isArray(pubkeys) ? pubkeys.slice(0, 100) : [];
  if (!list.length) return Promise.resolve({ items: [], kolItems: [], lookedUpAtIso: new Date().toISOString() });
  return authed("/v1/wallets/lookup", { method: "POST", body: { pubkeys: list }, signal });
}

/** KolWalletMapResponse: compact full map of 100%-verified KOL main & active side wallets (ETag 304 aware). */
export function kolWalletMap(signal) {
  const acct = getSession()?.accountId ?? "anon";
  return coalescedRead(
    `kolmap:${acct}`,
    [],
    async () => {
      const hasCached = sharedKols.accountId === acct && Boolean(sharedKols.version) && sharedKols.items.length > 0;
      const res = await authed("/v1/kols/wallet-map", {
        signal,
        allowNotModified: hasCached,
        headers: hasCached ? { "if-none-match": `"${sharedKols.version}"` } : undefined,
      });
      if (res?.notModified && hasCached) {
        return {
          version: sharedKols.version,
          updatedAtIso: new Date().toISOString(),
          items: sharedKols.items,
        };
      }
      return res;
    },
    signal,
  );
}

/** KolWalletsLookupResponse: batched exact lookup of up to 200 pubkeys against verified KOL wallets. */
export function lookupKolWallets(pubkeys, signal) {
  const list = Array.isArray(pubkeys) ? pubkeys.slice(0, 200) : [];
  if (!list.length) return Promise.resolve({ items: [], lookedUpAtIso: new Date().toISOString() });
  return authed("/v1/kols/lookup", { method: "POST", body: { pubkeys: list }, signal });
}

/** KolDirectorySnapshot: paginated Solana KOL directory with main & verified side wallets. */
export function kolDirectory(params = {}, signal) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === undefined || v === null || v === "" || v === false) continue;
    qs.set(k, String(v));
  }
  const q = qs.toString();
  return authed(`/v1/kols${q ? `?${q}` : ""}`, { signal });
}

/** KolExportResponse: export filtered KOL wallets for Axiom / Terminal tracker import. */
export function exportKolDirectory({ filters = {}, walletScope = "side", format = "axiom", maxRows = 500 } = {}, signal) {
  return authed("/v1/kols/export", { method: "POST", body: { filters, walletScope, format, maxRows }, signal });
}

/* ---------- Coins unlocked today (shared with the account's other browsers) ---------- */

const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

function readUnlocked() {
  const raw = cache.unlocked;
  const acct = getSession()?.accountId ?? null;
  if (!raw || raw.day !== utcDay() || raw.accountId !== acct) return { day: utcDay(), accountId: acct, items: [] };
  return { ...raw, items: Array.isArray(raw.items) ? raw.items : [] };
}

async function writeUnlocked(next) {
  cache.unlocked = next;
  await store.set({ [UNLOCKED_KEY]: next }).catch(() => {});
}

async function rememberUnlocked(v) {
  const next = readUnlocked();
  const i = next.items.findIndex((x) => x.mint === v.mint);
  const prev = i >= 0 ? next.items[i] : null;
  const pending = v.coverage === "retry_pending";
  const item = pending
    ? {
        mint: v.mint,
        name: v.name ?? prev?.name ?? null,
        symbol: v.symbol ?? prev?.symbol ?? null,
        imageUrl: v.imageUrl ?? prev?.imageUrl ?? null,
        launcher: prev?.launcher ?? null,
        venue: prev?.venue ?? null,
        pending: true,
        unlockedAtMs: prev?.unlockedAtMs ?? Date.now(),
        watchUntilMs: prev?.watchUntilMs ?? null,
      }
    : {
        mint: v.mint,
        name: v.name ?? prev?.name ?? null,
        symbol: v.symbol ?? prev?.symbol ?? null,
        imageUrl: v.imageUrl ?? prev?.imageUrl ?? null,
        launcher: v.launcher,
        venue: v.venue,
        unlockedAtMs: prev?.unlockedAtMs ?? Date.now(),
        watchUntilMs: v.watchUntilMs ?? null,
      };
  if (prev) next.items[i] = item;
  else next.items = [item, ...next.items].slice(0, 600);
  await writeUnlocked(next);
}

async function mergeUnlockedItems(items) {
  const next = readUnlocked();
  const byMint = new Map(next.items.map((x) => [x.mint, x]));
  for (const s of items ?? []) {
    if (!s?.mint) continue;
    const prev = byMint.get(s.mint);
    byMint.set(s.mint, {
      mint: s.mint,
      name: s.name ?? prev?.name ?? null,
      symbol: s.symbol ?? prev?.symbol ?? null,
      imageUrl: s.imageUrl ?? prev?.imageUrl ?? null,
      launcher: s.launcher ?? prev?.launcher ?? null,
      venue: s.venue ?? prev?.venue ?? null,
      pending: Boolean(s.pending && !prev?.launcher),
      unlockedAtMs: s.unlockedAtMs ?? prev?.unlockedAtMs ?? Date.now(),
      watchUntilMs: s.watchUntilMs ?? prev?.watchUntilMs ?? null,
    });
  }
  next.items = [...byMint.values()].sort((a, b) => (b.unlockedAtMs ?? 0) - (a.unlockedAtMs ?? 0)).slice(0, 600);
  await writeUnlocked(next);
  return next.items;
}

/** Sync today's unlocked coins from the API (every browser on the account). */
export async function syncUnlockedToday() {
  const res = await authed("/v1/scan/unlocked");
  return mergeUnlockedItems(res?.items ?? []);
}

/** [{ mint, launcher, venue, unlockedAtMs, watchUntilMs, pending? }] unlocked today, newest first. */
export const unlockedToday = () => readUnlocked().items;
export const isUnlockedToday = (mint) => readUnlocked().items.some((x) => x.mint === mint && !x.pending);
export async function clearUnlocked() {
  cache.unlocked = null;
  await store.remove(UNLOCKED_KEY).catch(() => {});
}
