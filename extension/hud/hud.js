/*
 * The snitchx HUD: floating overlay panel and compact 40px minimized bar.
 *
 * Runs as an extension page inside the overlay frame (content.js). Talks to
 * the snitchx API (api.js) and the live line (live.js); talks to the page's
 * overlay only to say "ready", its size ("open" / "pill"), drags and "close",
 * and hears back which coin the page shows.
 *
 * Screens: sign in, then Scan · Live · Wallets · KOLs · Account.
 */
import * as api from "./api.js";
import { createAutoUnlockGate, grantLeftAfterFastPaint } from "./auto-unlock.js";
import { createLive } from "./live.js";
import { SITE_URL, APP_URL } from "./config.js";
import {
  I, esc, XM, WM, bm, solMark, sig, meter, launcherMark, venueMark, termMark, sourceMark, roleEl, folderMark,
  LAUNCHERS, COVERAGE, CONFIDENCE, FLAGS, LAUNCH_PLATFORM_FLAGS, SOURCES, WALLET_STATE, WALLET_FOLDERS, WALLET_GROUP_ORDER,
  launcherLabel, venueLabel, confidenceBucket, resolveLaunchPlatform, walletRole, walletGroup, isMarketplaceWallet, marketplaceRoleInfo, sourceLabel, tierShort,
  pctOf, fmtSol, fmtMcap, estLaunchSolForBps, computeSequentialBuySolMap, walletHolding, chainBalancesLive, holdingIsLive, sniperRows, short, num, ageShort, countdown, clock, mintFromInput,
} from "./kit.js";

const hud = document.getElementById("hud");
let hudPort = null;
let hudPortReconnectTimer = 0;
function connectHudPort() {
  if (hudPort) return hudPort;
  if (typeof chrome?.runtime?.connect !== "function") return null;
  try {
    const p = chrome.runtime.connect({ name: "sx-hud" });
    hudPort = p;
    p.onMessage.addListener((m) => handleBrokerMessage(m));
    p.onDisconnect.addListener(() => {
      if (hudPort === p) hudPort = null;
      if (!hudPortReconnectTimer) {
        hudPortReconnectTimer = window.setTimeout(() => {
          hudPortReconnectTimer = 0;
          const reconnected = connectHudPort();
          if (reconnected && S.booted) toParent({ sx: "ready" });
        }, 250);
      }
    });
    return p;
  } catch (err) {
    void err;
    return null;
  }
}
const toParent = (msg) => {
  const p = connectHudPort();
  if (!p) return;
  try {
    p.postMessage(msg);
  } catch (err) {
    void err;
    hudPort = null;
    const retry = connectHudPort();
    if (retry) {
      try { retry.postMessage(msg); } catch (retryErr) { void retryErr; }
    }
  }
};
const SETTINGS_KEY = "sx.settings";
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TERMINALS = { "axiom.trade": "Axiom", "trade.padre.gg": "Terminal", "photon-sol.tinyastro.io": "Photon", "pump.fun": "pump.fun" };
const LINKS = {
  pricing: `${SITE_URL}/pricing/`,
  account: `${APP_URL}/account`,
  referrals: `${APP_URL}/account/referrals`,
  kols: `${APP_URL}/workspace/kols`,
  token: (m) => `https://solscan.io/token/${m}`,
  wallet: (a) => `https://solscan.io/account/${a}`,
};

/* ------------------------------------------------------------ state */
const S = {
  booted: false,
  signed: false,
  profile: null,
  screen: "scan",
  mode: "open",
  auth: { step: "email", email: "", password: "", invite: "", showInvite: false, pairCode: "", showPair: false, pairing: false, sending: false, verifying: false, error: "", challenge: null, otp: ["", "", "", "", "", ""] },
  page: { host: "", url: "", candidates: [], explicitMint: null, symbol: null },
  scan: { mint: null, source: null, light: null, full: null, loading: false, unlocking: false, error: "", wFilter: "all", closed: {}, pick: [] },
  live: { tab: "deploys", venue: "all", snapshot: null, shown: null, paused: false, held: 0, status: "off", baton: null, lastDump: null },
  watch: new Map(), // mint → { mint, launcher, boughtBps, remainingBps, updatedAtMs, watchUntilMs }
  muted: new Set(),
  wallets: { data: null, loading: false, error: "", source: "all", tier: "all", age30: true, sol05: true, q: "", sel: new Set(), prefix: "sx-shelf", emoji: "" },
  kolDir: { data: null, loading: false, error: "", platform: "all", hasSides: false, sort: "pnl30d_desc", q: "", offset: 0, expanded: null },
  account: { confirm: null, removing: null, error: "" },
  settings: { showOnSites: true, inlineLabels: true, autoUnlock: true, exitAlerts: true, startPill: false },
  market: { mint: null, marketCapUsd: null, marketCapSol: null, solUsdPrice: 0, holders: {} },
  shelf: new Map(), // pubkey -> shelf wallet item (bounded 600)
  kols: new Map(), // pubkey -> KolWalletBadgeWire (bounded 2,500)
  open: {},
  toast: "",
};
const SHELF_MAX = 600;
const KOL_MAX = 2_500;
const checkedBundleShelfMints = new Set();
const hudTabId = Math.random().toString(36).slice(2);
let hudSyncBus = null;
try {
  if (typeof BroadcastChannel === "function") {
    hudSyncBus = new BroadcastChannel("snitchx-hud-sync");
    hudSyncBus.onmessage = (ev) => {
      const d = ev?.data;
      if (!d || d.tabId === hudTabId || d.type !== "full_verdict" || !d.verdict?.mint) return;
      const myAcct = api.getSession()?.accountId ?? null;
      if (d.accountId && myAcct && d.accountId !== myAcct) return;
      const v = d.verdict;
      if (S.scan.mint !== v.mint) return;
      const cur = S.scan.full;
      const shouldAdopt = !cur
        || cur.coverage === "partial"
        || (v.wallets?.length ?? 0) > (cur.wallets?.length ?? 0)
        || v.insiderRemainingBps !== cur.insiderRemainingBps;
      if (!shouldAdopt) return;
      if (typeof v.solUsdPrice === "number" && v.solUsdPrice > 0) S.market.solUsdPrice = v.solUsdPrice;
      S.scan.full = v;
      S.scan.light = null;
      S.scan.loading = false;
      watchVerdict(v);
      void lookupBundleShelf(v);
      syncPendingScanPoll();
      pushInlineState();
      render();
    };
  }
} catch (err) {
  void err;
  hudSyncBus = null;
}
function broadcastFullVerdict(v) {
  if (!hudSyncBus || !v?.mint) return;
  try {
    hudSyncBus.postMessage({ tabId: hudTabId, accountId: api.getSession()?.accountId ?? null, type: "full_verdict", verdict: v });
  } catch (err) {
    void err;
  }
}
function rememberShelfItems(items) {
  if (!Array.isArray(items) || !items.length) return false;
  let added = false;
  for (const item of items) {
    if (!item?.pubkey || !B58.test(item.pubkey)) continue;
    if (!S.shelf.has(item.pubkey)) added = true;
    else S.shelf.delete(item.pubkey);
    if (S.shelf.size >= SHELF_MAX) {
      const oldest = S.shelf.keys().next().value;
      if (oldest !== undefined) S.shelf.delete(oldest);
    }
    S.shelf.set(item.pubkey, item);
  }
  return added;
}
function rememberKolItems(items, { replace = false } = {}) {
  if (!Array.isArray(items) || (!items.length && !replace)) return false;
  let changed = false;
  const prevByPk = replace ? new Map(S.kols) : null;
  if (replace) {
    S.kols.clear();
  }
  for (const item of items) {
    if (!item?.pubkey || !B58.test(item.pubkey) || !item?.kolSlug) continue;
    const prev = prevByPk ? prevByPk.get(item.pubkey) : S.kols.get(item.pubkey);
    if (
      !prev ||
      prev.kolSlug !== item.kolSlug ||
      prev.role !== item.role ||
      prev.displayName !== item.displayName ||
      prev.avatarUrl !== item.avatarUrl ||
      prev.proofSummary !== item.proofSummary ||
      prev.hop !== item.hop
    ) {
      changed = true;
    }
    if (S.kols.has(item.pubkey)) S.kols.delete(item.pubkey);
    if (S.kols.size >= KOL_MAX) {
      const oldest = S.kols.keys().next().value;
      if (oldest !== undefined) S.kols.delete(oldest);
    }
    S.kols.set(item.pubkey, item);
  }
  if (replace && prevByPk && prevByPk.size !== S.kols.size) {
    changed = true;
  }
  return changed;
}
async function lookupBundleShelf(full) {
  if (!full?.mint || !Array.isArray(full.wallets) || !full.wallets.length || !S.signed || !paid()) return;
  if (checkedBundleShelfMints.has(full.mint)) return;
  checkedBundleShelfMints.add(full.mint);
  if (checkedBundleShelfMints.size > 120) {
    const oldest = checkedBundleShelfMints.values().next().value;
    if (oldest !== undefined) checkedBundleShelfMints.delete(oldest);
  }
  const pubkeys = full.wallets
    .map((w) => w.pubkey)
    .filter((pk) => typeof pk === "string" && B58.test(pk) && !S.shelf.has(pk))
    .slice(0, 100);
  if (!pubkeys.length) return;
  try {
    const res = await api.lookupWallets(pubkeys);
    let changed = false;
    if (Array.isArray(res?.items) && res.items.length) {
      changed = rememberShelfItems(res.items) || changed;
      api.saveSharedShelf?.(res.items);
      if (S.settings.inlineLabels !== false) toParent({ sx: "inlineShelfWallets", items: res.items });
    }
    if (Array.isArray(res?.kolItems) && res.kolItems.length) {
      changed = rememberKolItems(res.kolItems) || changed;
      api.saveSharedKols?.(res.kolItems);
      if (S.settings.inlineLabels !== false) toParent({ sx: "inlineKolWallets", items: res.kolItems, apiBase: api.API_BASE });
    }
    if (changed && S.scan.mint === full.mint && S.screen === "scan") render();
  } catch (err) {
    void err;
  }
}
const WSOL_TRANSIT_ROLES = new Set([
  "FRONT_WALLET",
  "HANDOVER_FRONT_SELLER",
  "RELAY_FRONT_SELLER",
  "TEMP_CASCADE_HOLDER",
  "DEV_BLOCK0_CLEANUP_SPLITTER",
]);
const WSOL_DEST_ROLES = new Set(["FINAL_HOLDER", "RELAY_BUYBACK_RECIPIENT"]);
const MIN_MEANINGFUL_TRIM_BPS = 5;
const WALLET_FLASH_MS = 740;

const scanLiveUi = {
  mint: null,
  groupByWallet: new Map(), // pubkey -> locked folder ("dev" | "bundle" | "outside")
  rankByWallet: new Map(),  // pubkey -> locked intra-mint slot rank
  nextRank: 0,
  prevByWallet: new Map(),  // pubkey -> { remBps, boughtBps, bagFillPct }
  flashByWallet: new Map(), // pubkey -> { dir: "sell" | "buy", fromFillPct, toFillPct, seq, untilMs }
  flashTimers: new Map(),   // pubkey -> timeoutId
  domSig: "",
};
let activeScanModel = null;

function resetScanLiveUi(mint = null) {
  for (const tid of scanLiveUi.flashTimers.values()) clearTimeout(tid);
  scanLiveUi.flashTimers.clear();
  scanLiveUi.mint = mint;
  scanLiveUi.groupByWallet.clear();
  scanLiveUi.rankByWallet.clear();
  scanLiveUi.nextRank = 0;
  scanLiveUi.prevByWallet.clear();
  scanLiveUi.flashByWallet.clear();
  scanLiveUi.domSig = "";
}

function pinnedWalletGroup(w, mint) {
  const pk = w?.pubkey;
  if (mint && pk && scanLiveUi.mint === mint) {
    const locked = scanLiveUi.groupByWallet.get(pk);
    if (locked) return locked;
    const g = walletGroup(w);
    scanLiveUi.groupByWallet.set(pk, g);
    return g;
  }
  return walletGroup(w);
}

function ensurePinnedWalletOrder(wallets, mint) {
  if (!mint || !Array.isArray(wallets) || !wallets.length) return;
  if (scanLiveUi.mint !== mint) resetScanLiveUi(mint);
  if (scanLiveUi.rankByWallet.size === 0) {
    const initial = [...wallets].sort((a, b) =>
      (b.boughtBps ?? 0) - (a.boughtBps ?? 0)
      || (a.confidence === b.confidence ? 0 : a.confidence === "VERIFIED" ? -1 : 1)
      || String(a.pubkey ?? "").localeCompare(String(b.pubkey ?? "")),
    );
    for (const w of initial) {
      if (!w?.pubkey) continue;
      if (!scanLiveUi.groupByWallet.has(w.pubkey)) scanLiveUi.groupByWallet.set(w.pubkey, walletGroup(w));
      if (!scanLiveUi.rankByWallet.has(w.pubkey)) scanLiveUi.rankByWallet.set(w.pubkey, scanLiveUi.nextRank++);
    }
    return;
  }
  const additions = [];
  for (const w of wallets) {
    if (!w?.pubkey) continue;
    if (!scanLiveUi.groupByWallet.has(w.pubkey)) scanLiveUi.groupByWallet.set(w.pubkey, walletGroup(w));
    if (!scanLiveUi.rankByWallet.has(w.pubkey)) additions.push(w);
  }
  if (additions.length) {
    additions.sort((a, b) =>
      (b.boughtBps ?? 0) - (a.boughtBps ?? 0)
      || String(a.pubkey ?? "").localeCompare(String(b.pubkey ?? "")),
    );
    for (const w of additions) {
      scanLiveUi.rankByWallet.set(w.pubkey, scanLiveUi.nextRank++);
    }
  }
}

/** The trading page's scraped figures for one wallet of this coin, or null. */
function pageHolderFor(pubkey, mint) {
  if (!mint || S.market.mint !== mint || !S.market.holders) return null;
  return Object.hasOwn(S.market.holders, pubkey) ? S.market.holders[pubkey] : null;
}
/**
 * What a wallet holds: our chain read while the exit watch runs, the page's balance once it is over.
 * A sniper row also needs a recent read of its own (kit.holdingIsLive), since we only re-read those
 * while the coin is on a watch list.
 */
function resolveHolding(w, mint) {
  return walletHolding(w, pageHolderFor(w.pubkey, mint), holdingIsLive(S.scan.full, w, mint));
}

function computeClusterSupplyTotals(wallets, fallbackBoughtBps, fallbackRemBps, mint) {
  const fbBought = Math.max(0, Math.min(10_000, Number(fallbackBoughtBps ?? 0)));
  const fbRem = Math.max(0, Math.min(10_000, Number(fallbackRemBps ?? 0)));
  if (!Array.isArray(wallets) || wallets.length === 0) {
    const b = Math.max(fbBought, fbRem);
    return { boughtBps: b, remBps: fbRem, soldBps: Math.max(0, b - fbRem) };
  }
  let grossBought = 0;
  let totalRem = 0;
  let dispersalSrcOut = 0;
  let dispersalDstIn = 0;
  let partialWsolSrcOut = 0;
  let wsolDstIn = 0;
  for (const w of wallets) {
    const { remBps, boughtBps } = resolveHolding(w, mint);
    const roles = Array.isArray(w.roles) ? w.roles : [];
    const isWsolTransit = roles.some((r) => WSOL_TRANSIT_ROLES.has(r));
    const isWsolDest = roles.some((r) => WSOL_DEST_ROLES.has(r)) && !isWsolTransit;
    const isDispersalSrc = roles.includes("DISPERSAL_SOURCE");
    const isDispersalDst = roles.includes("DISPERSAL_RECIPIENT");
    totalRem += remBps;
    if (!(remBps === 0 && isWsolTransit)) {
      grossBought += boughtBps;
    }
    if (isDispersalSrc) dispersalSrcOut += Math.max(0, boughtBps - remBps);
    if (isDispersalDst) dispersalDstIn += boughtBps;
    if (isWsolTransit && remBps > 0) partialWsolSrcOut += Math.max(0, boughtBps - remBps);
    if (isWsolDest) wsolDstIn += boughtBps;
  }
  const clampedRem = Math.min(10_000, totalRem);
  const dedupedBought = grossBought - Math.min(dispersalSrcOut, dispersalDstIn) - Math.min(partialWsolSrcOut, wsolDstIn);
  const clampedBought = Math.min(10_000, Math.max(clampedRem, dedupedBought));
  return {
    boughtBps: clampedBought,
    remBps: clampedRem,
    soldBps: Math.max(0, clampedBought - clampedRem),
  };
}

function recordWalletMovement(pubkey, remBps, boughtBps, bagFillPct) {
  if (!pubkey) return;
  const prev = scanLiveUi.prevByWallet.get(pubkey);
  if (!prev) {
    scanLiveUi.prevByWallet.set(pubkey, { remBps, boughtBps, bagFillPct });
    return;
  }
  if (remBps !== prev.remBps || boughtBps > prev.boughtBps) {
    const isBuyMove = remBps > prev.remBps || boughtBps > prev.boughtBps;
    const dir = isBuyMove ? "buy" : "sell";
    const fromFillPct = isBuyMove
      ? (boughtBps > prev.boughtBps && boughtBps > 0
          ? Math.max(6, Math.min(96, Math.round((prev.remBps / boughtBps) * 100)))
          : prev.bagFillPct)
      : prev.bagFillPct;
    const old = scanLiveUi.flashByWallet.get(pubkey);
    scanLiveUi.flashByWallet.set(pubkey, {
      dir,
      fromFillPct,
      toFillPct: bagFillPct,
      seq: (old?.seq ?? 0) + 1,
      untilMs: Date.now() + WALLET_FLASH_MS,
    });
  }
  scanLiveUi.prevByWallet.set(pubkey, { remBps, boughtBps, bagFillPct });
}

const scrollMemo = new Map();
let dragging = false;
const framePos = { x: 0, y: 0 }; // where the overlay says the frame is (page pixels)
let renderQueued = false;

const plan = () => S.profile?.planTier ?? api.getSession()?.planTier ?? "free";
const paid = () => plan() === "starter" || plan() === "pro" || plan() === "apex";
const canExport = () => plan() === "pro" || plan() === "apex";
const planLabel = () => ({ starter: "Starter", pro: "Pro", apex: "Apex" }[plan()] ?? "Free");
const quota = () => S.profile?.quota ?? null;
const unlocksLeft = () => { const q = quota(); return q ? Math.max(0, q.dailyMintUnlockLimit - q.unlockedMintsToday) : null; };
const coldLeft = () => { const q = quota(); return q ? Math.max(0, q.dailyColdScanLimit - q.coldScansToday) : null; };
const msToUtcMidnight = () => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - Date.now(); };

/* ------------------------------------------------------------ words for errors */
const AUTH_ERRORS = {
  invalid_otp_code: "That code didn't match. Check the email and try again.",
  invalid_or_expired_otp: "That code didn't match. Check the email and try again.",
  invalid_credentials: "That password didn't match. Try again.",
  password_login_disabled: "Password sign-in is turned off. Use a 6-digit code instead.",
  otp_expired: "That code expired. Send a new one.",
  otp_max_attempts: "Too many tries on this code. Send a new one.",
  otp_resend_cooldown: "Wait a moment before sending another code.",
  device_limit_reached: "Every browser slot on your plan is in use. Remove one in your account on app.snitchx.io, then sign in here.",
  device_swap_cooldown: "You removed a browser recently. Its slot frees up 24 hours after removing it.",
  invite_required: "snitchx is invite-only right now. Add your invite code.",
  invite_not_found: "We don't know that invite code. Check it and try again.",
  invite_expired: "That invite code has expired.",
  invite_revoked: "That invite code no longer works.",
  invite_exhausted: "That invite code has been used up.",
  invite_paused: "That invite code is paused right now.",
  invite_email_restricted: "That invite is for a different email address.",
  invite_domain_restricted: "That invite is for a different email domain.",
  invite_subnet_limit: "Too many sign-ups from this network with that invite.",
  turnstile_failed: "We need a quick human check first. Sign in once on app.snitchx.io, then try here again.",
  invalid_or_expired_handoff: "That pairing code is invalid or expired. Generate a fresh one on app.snitchx.io.",
  invalid_pkce_verifier: "That pairing code could not be verified. Generate a fresh one on app.snitchx.io.",
  rate_limited: "Too many tries. Wait a minute and try again.",
  account_suspended: "This account is suspended.",
  invalid_request: "Check the email address and try again.",
};
const SCAN_ERRORS = {
  daily_unlock_limit_reached: "You've used today's unlocks. They reset at 00:00 UTC.",
  daily_cold_scan_limit_reached: "You've used today's cold scans. They reset at 00:00 UTC.",
  rate_limited: "Too many scans at once. Wait a few seconds and try again.",
  invalid_request: "That doesn't look like a Solana coin address.",
};
const errText = (err, map) => map[err?.code] ?? (err?.code === "network" ? err.message : err?.message || "Something went wrong. Try again.");

/* ------------------------------------------------------------ atoms */
const sw = (key, label, on) => `<button class="sw" role="switch" aria-checked="${Boolean(on)}" aria-label="${esc(label)}" data-act="sw" data-k="${key}"></button>`;
const ext = (href, inner, cls = "lnk") => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
const copyBtn = (text, label = "Copy address") => `<button class="ico sm" title="${label}" aria-label="${label}" data-act="copy" data-v="${esc(text)}">${I("copy", "s12")}</button>`;
const addrLink = (a, href = LINKS.wallet(a)) => `<span class="addr">${ext(href, short(a), "mono alink")}${copyBtn(a)}</span>`;
const skelRows = (n, w = [60, 90, 40]) => Array.from({ length: n }, () => `<div class="row" style="grid-template-columns:${w.map((x) => `${x}px`).join(" ")} 1fr;min-height:30px">${w.map(() => `<span class="skel"></span>`).join("")}<span></span></div>`).join("");
const errEl = (t) => (t ? `<p class="err" role="alert">${I("alert", "s12")}<span>${esc(t)}</span></p>` : "");
const planChip = () => `<span class="chip plan">${esc(plan().toUpperCase())}</span>`;

const IMG_CACHE_MAX = 300;
const imgState = new Map(); // src -> "ok" | retryAfterMs
const imgMisses = new Map(); // src -> missCount
function mapSetBounded(map, k, v) {
  if (!k) return;
  if (map.has(k)) map.delete(k);
  else if (map.size >= IMG_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(k, v);
}
const tokenImgSrc = (u) => {
  if (typeof u !== "string" || !u) return null;
  if (/^(https?:|data:)/.test(u)) return u;
  return u.startsWith("/") ? `${api.API_BASE}${u}` : null;
};
const monogramOf = (c) => {
  const raw = String(c?.symbol || c?.name || c?.mint || "SX").replace(/[^A-Za-z0-9]/g, "");
  return (raw.slice(0, 2) || "SX").toUpperCase();
};
function coinAvatarEl(c, cls = "") {
  const src = tokenImgSrc(c?.imageUrl);
  const st = src ? imgState.get(src) : null;
  const suppressed = typeof st === "number" && Date.now() < st;
  const loaded = st === "ok";
  const showImg = Boolean(src && !suppressed);
  const px = cls === "sm" ? 24 : 28;
  return `<span class="c-av${cls ? ` ${cls}` : ""}${loaded ? " loaded" : ""}" aria-hidden="true"><span>${esc(monogramOf(c))}</span>${showImg ? `<img src="${esc(src)}" alt="" width="${px}" height="${px}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ""}</span>`;
}
const wltsCount = (b) => (b ? String(b).trim().replace("-", "–") : "");
const deploySubline = (c) => {
  const fs = (c.flags ?? []).filter((f) => FLAGS[f]);
  const danger = fs.find((f) => FLAGS[f].tone === "danger");
  if (danger) return [FLAGS[danger].label, true];
  const warn = fs.find((f) => FLAGS[f].tone === "warn");
  if (warn) return [FLAGS[warn].label, false];
  const info = fs.find((f) => !LAUNCH_PLATFORM_FLAGS[f]);
  if (info) return [FLAGS[info].label, false];
  const plat = resolveLaunchPlatform(c);
  if (plat) return [`Via ${plat.label}`, false];
  return [c.launcher === "ORGANIC" ? "No bundle" : "Bundled", false];
};
const deploySkelRows = (n = 6) => Array.from({ length: n }, () => `
  <div class="d-skel" aria-hidden="true">
    <span class="d-coin">
      <span class="skel d-skel-av"></span>
      <span class="d-meta" style="gap:5px"><span class="skel" style="width:96px"></span><span class="skel" style="width:74px;height:8px"></span></span>
    </span>
    <span class="d-lnch-col" style="gap:5px"><span class="skel" style="width:68px"></span><span class="skel" style="width:78px;height:8px"></span></span>
    <span class="d-num-col" style="gap:5px"><span class="skel" style="width:30px"></span><span class="skel" style="width:42px;height:8px"></span></span>
  </div>`).join("");

/* ------------------------------------------------------------ shell */
function shell(v) {
  if (S.mode === "pill") return bar();
  const st = liveWord();
  return `
  <div class="a-head" data-drag>
    ${WM()}<span class="sp"></span>
    ${S.signed ? `${st}${planChip()}` : ""}
    <button class="ico" title="Minimize to the bar" aria-label="Minimize" data-act="minimize">${I("minus")}</button>
    <button class="ico" title="Hide on this tab (the toolbar button brings it back)" aria-label="Close" data-act="close">${I("close")}</button>
  </div>
  ${S.signed ? `<nav class="a-nav utabs" role="tablist" aria-label="Workspaces">${[
    ["scan", "Scan", "crosshair"], ["live", "Live", "radar"], ["wallets", "Wallets", "wallet"], ["kols", "KOLs", "users"], ["account", "Account", "user"],
  ].map(([k, l, ic]) => `<button role="tab" aria-selected="${S.screen === k}" data-act="screen" data-k="${k}">${I(ic, "s12")}${l}${k === "live" && activeWatch().length ? ` <span class="n ${S.live.lastDump && Date.now() - S.live.lastDump.atMs < 120_000 ? "hot" : ""}">${activeWatch().length}</span>` : ""}</button>`).join("")}</nav>` : ""}
  <div class="a-body scroll" data-scroll="${S.signed ? S.screen : "entry"}">${v.body}</div>
  ${v.foot ? `<div class="a-foot">${v.foot}</div>` : ""}
  ${S.toast ? `<div class="toast show" role="status">${I("check", "s12")}${esc(S.toast)}</div>` : ""}
  <div class="a-resize" data-resize title="Drag to resize height · double-click to reset"><i></i></div>`;
}

function liveWord() {
  if (!paid()) return "";
  const s = S.live.status;
  if (s === "live") return `<span class="a-live" title="Live exits are streaming">${sig(3)}Live</span>`;
  if (s === "connecting" || s === "retrying") return `<span class="a-live off">${sig(2)}${s === "retrying" ? "Reconnecting" : "Connecting"}</span>`;
  return `<span class="a-live off">${sig(1)}Offline</span>`;
}

/** The minimized bar: one line for the screen you left, the chevron opens it again. */
function bar() {
  return `
  <div class="c-bar" data-drag title="Drag to move · double-click to open">
    ${XM()}${barLine().join('<span class="sp"></span>')}
    <button class="ico" title="Open" aria-label="Open the HUD" aria-expanded="false" data-act="expand">${I("chevronDown")}</button>
    <button class="ico" title="Hide on this tab (the toolbar button brings it back)" aria-label="Close" data-act="close">${I("close")}</button>
  </div>`;
}

function barLine() {
  if (!S.signed) return [`<span class="v">Sign in to see who launched this coin</span>`, ""];
  const dump = S.live.lastDump;
  const dumping = Boolean(dump && Date.now() - dump.atMs < 120_000);
  // A dump on another coin takes the bar; on the coin on screen it keeps the bar and turns its numbers red.
  if (dumping && dump.mint !== S.scan.mint) {
    return [`<span class="tok mono">${short(dump.mint)}</span><span class="v">insiders selling · ${pctOf(dump.fromBps)}% → ${pctOf(dump.toBps)}%</span>`, `<span class="dot" title="Insiders selling"></span>`];
  }
  if (S.screen === "live") {
    const t = S.live.snapshot?.totals;
    return [t ? `<span class="v"><b>${num(t.launchesLast5m)}</b> launches in 5 min · <b>${t.bundledSharePctRounded}%</b> bundled</span>` : `<span class="v">Live launches</span>`, activeWatch().length ? `<span class="dot ok" title="Watching ${activeWatch().length}"></span>` : ""];
  }
  if (S.screen === "wallets") {
    const k = S.wallets.data?.kpis;
    return [k ? `<span class="v"><b>${num(k.readyCount)}</b> wallets on shelf · <b>${num(k.acquired24hCount)}</b> picked up today</span>` : `<span class="v">Unmasked wallets</span>`, ""];
  }
  if (S.screen === "kols") {
    const k = S.kolDir.data?.kpis;
    return [k ? `<span class="v"><b>${num(k.totalKols)}</b> KOLs · <b>${num(k.totalSideWallets)}</b> verified side wallets</span>` : `<span class="v">KOL directory</span>`, ""];
  }
  if (S.screen === "account") {
    const q = quota();
    return [q && paid() ? `${planChip()}<span class="v"><b>${q.unlockedMintsToday}</b> / ${q.dailyMintUnlockLimit} unlocks today</span><span class="mm">${meter(q.unlockedMintsToday, q.dailyMintUnlockLimit, "thin")}</span>` : `${planChip()}<span class="v">${esc(S.profile?.email ?? "Account")}</span>`, ""];
  }
  const v = verdict();
  if (!S.scan.mint) return [`<span class="v">Open a coin to see who launched it</span>`, ""];
  // Minimized bar: $TICKER, launcher mark, "Proxima · 24.2% → 18.6%", meter … live dot.
  const sym = coinSymbol();
  const tok = sym ? `<span class="tok">$${esc(sym)}</span>` : `<span class="tok mono">${short(S.scan.mint)}</span>`;
  if (S.scan.loading && !v) return [`${tok}<span class="v">checking…</span>`, ""];
  if (v?.notLaunchpadToken === true) return [`${tok}<span class="v">not a launchpad token</span>`, ""];
  if (!v || isUntraced(v)) return [`${tok}<span class="v">not traced yet</span>`, ""];
  const n = walletCount(v);
  const watching = S.watch.has(S.scan.mint) && !S.muted.has(S.scan.mint);
  const bundled = LAUNCHERS[v.launcher]?.bundled;
  const plat = !bundled ? resolveLaunchPlatform(v) : null;
  const barTotals = S.scan.full?.mint === S.scan.mint
    ? computeClusterSupplyTotals(S.scan.full.wallets, v.insiderBoughtBps, v.insiderRemainingBps, S.scan.mint)
    : { boughtBps: v.insiderBoughtBps ?? 0, remBps: v.insiderRemainingBps ?? 0 };
  const barIcon = plat?.brand ? bm(plat.brand, 15) : launcherMark(v.launcher, 16);
  const barDetail = bundled && n > 1
    ? `<span class="${dumping ? "dng" : ""}" title="${dumping ? "Insiders selling" : "Insiders bought → hold"}">${pctOf(barTotals.boughtBps)}% → ${pctOf(barTotals.remBps)}%</span>`
    : plat
      ? `via ${esc(plat.label)}`
      : n > 1
        ? `${n} wallets`
        : "1 wallet";
  return [
    `${tok}${barIcon}<span class="v"><b>${esc(launcherLabel(v.launcher))}</b> · ${barDetail}</span>${barTotals.boughtBps ? `<span class="mm">${meter(barTotals.remBps, barTotals.boughtBps, "thin")}</span>` : ""}`,
    watching ? `<span class="dot" title="Watching exits"></span>` : "",
  ];
}

/** The ticker for the coin on screen: page hint first, falling back to API metadata symbol. */
const coinSymbol = () => {
  const v = S.scan.full ?? S.scan.light;
  const pageSym = S.scan.source === "page" && S.scan.pageUrl === S.page.url ? S.page.symbol : null;
  return pageSym || v?.symbol || null;
};

/* ============================================================ SIGN IN */
function entry() {
  const a = S.auth;
  const foot = `<span class="dim lm" style="font-size:11px;white-space:normal">${I("browser", "s12")}<span>Signs this browser in as one of your plan's browser slots.</span></span>`;
  if (a.step === "email") return { body: `
    <div style="padding-top:20px;display:flex;flex-direction:column;gap:6px">
      <h1 style="margin:0;font:500 24px/1.15 var(--f-head);letter-spacing:-.02em">Sign in</h1>
      <p class="ink2" style="margin:0">See who launched every coin you open on Axiom, Terminal, Photon and pump.fun.</p>
    </div>
    <form style="display:flex;flex-direction:column;gap:12px;margin-top:8px" data-form="send">
      <label class="lbl" for="em">Email</label>
      <div class="field" style="margin-top:-8px">${I("mail")}<input id="em" type="email" value="${esc(a.email)}" autocomplete="email" placeholder="you@example.com" required /></div>
      ${a.showInvite ? `
        <label class="lbl" for="inv">Invite code</label>
        <div class="field" style="margin-top:-8px">${I("link")}<input id="inv" value="${esc(a.invite)}" autocomplete="off" placeholder="From a snitchx.io/@ link" /></div>` : ""}
      <button class="btn full" type="submit" ${a.sending ? "disabled" : ""}>${I("mail", "s12")}${a.sending ? "Sending…" : "Send 6-digit code"}</button>
      ${errEl(a.error)}
      <div style="display:flex;gap:14px;flex-wrap:wrap">
        ${a.showInvite ? "" : `<button type="button" class="lnk" style="font-size:11.5px" data-act="showInvite">Have an invite code?</button>`}
        ${a.showPair ? "" : `<button type="button" class="lnk" style="font-size:11.5px" data-act="showPair">Have a web pairing code?</button>`}
      </div>
    </form>
    ${a.showPair ? `
    <form style="display:flex;flex-direction:column;gap:8px;margin-top:8px;padding-top:10px;border-top:1px solid var(--line)" data-form="pair">
      <label class="lbl" for="pair">Web pairing code</label>
      <div class="field" style="margin-top:-4px">${I("link")}<input id="pair" value="${esc(a.pairCode)}" autocomplete="off" spellcheck="false" placeholder="sxh_…" required /></div>
      <button class="btn ghost full" type="submit" ${a.pairing ? "disabled" : ""}>${I("shieldCheck", "s12")}${a.pairing ? "Pairing…" : "Connect with pairing code"}</button>
    </form>` : ""}`, foot };

  if (a.step === "password") return { body: `
    <div style="padding-top:20px;display:flex;flex-direction:column;gap:6px">
      <h1 style="margin:0;font:500 24px/1.15 var(--f-head);letter-spacing:-.02em">Enter password</h1>
      <p class="ink2" style="margin:0">Signing in as <span style="color:var(--ink)">${esc(a.challenge?.emailMasked ?? a.email)}</span> · <button class="lnk" data-act="authBack">change</button></p>
    </div>
    <form style="display:flex;flex-direction:column;gap:12px;margin-top:8px" data-form="password">
      <label class="lbl" for="pw">Password</label>
      <div class="field" style="margin-top:-8px">${I("lock")}<input id="pw" type="password" value="${esc(a.password)}" autocomplete="current-password" placeholder="Enter your password" required /></div>
      <button class="btn full" type="submit" ${a.verifying ? "disabled" : ""}>${I("shieldCheck", "s12")}${a.verifying ? "Signing in…" : "Sign in"}</button>
      ${errEl(a.error)}
      <div style="display:flex;gap:14px;flex-wrap:wrap">
        <button type="button" class="lnk" style="font-size:11.5px" data-act="showOtp">Have a 6-digit code?</button>
        <button type="button" class="lnk" style="font-size:11.5px" data-act="showPairFromPw">Have a web pairing code?</button>
      </div>
    </form>`, foot };

  const c = a.challenge;
  const full = a.otp.every((d) => d);
  return { body: `
    <div style="padding-top:20px;display:flex;flex-direction:column;gap:6px">
      <h1 style="margin:0;font:500 24px/1.15 var(--f-head);letter-spacing:-.02em">Check your email</h1>
      <p class="ink2" style="margin:0">Code sent to <span style="color:var(--ink)">${esc(c?.emailMasked ?? a.email)}</span> · <button class="lnk" data-act="authBack">change</button></p>
    </div>
    <div style="margin-top:12px" class="otp">${a.otp.map((d, i) => `<input inputmode="numeric" autocomplete="${i ? "off" : "one-time-code"}" aria-label="Digit ${i + 1}" value="${esc(d)}" data-otp="${i}" ${a.verifying ? "disabled" : ""} />`).join("")}</div>
    <div style="display:flex;justify-content:space-between" class="dim">
      <span data-until="${c?.expiresAtMs ?? 0}" data-fmt="Expires in {t}" data-done="Code expired">${c ? `Expires in ${clock(c.expiresAtMs - Date.now())}` : ""}</span>
      ${c && c.resendAvailableAtMs > Date.now()
        ? `<span data-until="${c.resendAvailableAtMs}" data-fmt="Resend in {t}" data-rerender="1">Resend in ${clock(c.resendAvailableAtMs - Date.now())}</span>`
        : `<button class="lnk" data-act="resend" ${a.sending ? "disabled" : ""}>${a.sending ? "Sending…" : "Send a new code"}</button>`}
    </div>
    ${c && !c.emailDelivered && c.status !== "password_required" ? `<p class="note">The email didn't go out this time. Send a new code in a moment.</p>` : ""}
    <button class="btn full" data-act="verify" ${full && !a.verifying ? "" : "disabled"}>${I("shieldCheck", "s12")}${a.verifying ? "Checking…" : "Verify and open"}</button>
    ${errEl(a.error)}`, foot };
}

/* ============================================================ SCAN */
const verdict = () => S.scan.full ?? S.scan.light;
const isUntraced = (v) => !v || v.known === false || v.coverage === "cold_requires_pro";
const walletCount = (v) => (v?.wallets ? v.wallets.length : v?.linkedWalletCount ?? 0);
const repeatShort = (v) => {
  const raw = v?.repeatDev ? v.repeatDev.priorLaunchCount : v?.repeatDevPriorLaunches;
  if (raw == null) return "—";
  const n = Number(raw);
  if (!Number.isFinite(n) || n > 500) return "First";
  return n ? `${n} prior` : "First";
};

function currentSolUsd() {
  return S.scan.full?.solUsdPrice || S.market.solUsdPrice || 0;
}

function currentMarketCapSol(mint) {
  if (!mint || S.market.mint !== mint) return null;
  if (typeof S.market.marketCapSol === "number" && S.market.marketCapSol > 0) return S.market.marketCapSol;
  const solUsd = currentSolUsd();
  if (typeof S.market.marketCapUsd === "number" && S.market.marketCapUsd > 0 && solUsd > 0) {
    return S.market.marketCapUsd / solUsd;
  }
  return null;
}

function parsePositiveSolFromLamports(raw) {
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n / 1e9 : null;
}

function walletSupplyShares(w, boughtBps, remBps) {
  const boughtRaw = w?.boughtTokensRaw != null && w.boughtTokensRaw !== "" ? Number(w.boughtTokensRaw) : 0;
  const soldRaw = w?.soldTokensRaw != null && w.soldTokensRaw !== "" ? Number(w.soldTokensRaw) : 0;
  let supplyRaw = 1e15;
  if (boughtRaw > 0 && boughtBps > 0) {
    const inferred = boughtRaw / (boughtBps / 10_000);
    if (Number.isFinite(inferred) && inferred > 0) supplyRaw = inferred;
  }
  const boughtShare = boughtRaw > 0 && supplyRaw > 0
    ? boughtRaw / supplyRaw
    : boughtBps / 10_000;
  const netSoldShare = Math.max(0, boughtBps - remBps) / 10_000;
  const actualSoldShare = soldRaw > 0 && supplyRaw > 0
    ? soldRaw / supplyRaw
    : netSoldShare;
  return { boughtShare, netSoldShare, actualSoldShare };
}

function fmtExitAgo(tsMs) {
  if (typeof tsMs !== "number" || !Number.isFinite(tsMs) || tsMs <= 0) return null;
  if (Date.now() - tsMs < 5_000) return "just now";
  return `${ageShort(tsMs)} ago`;
}

function walletSolValues(w, seqBuyMap, mcSol, mint) {
  const liveH = pageHolderFor(w.pubkey, mint);
  const solUsd = currentSolUsd();
  const { remBps, boughtBps, pageHoldingSol } = resolveHolding(w, mint);
  const soldBps = Math.max(0, boughtBps - remBps);
  const { boughtShare, netSoldShare, actualSoldShare } = walletSupplyShares(w, boughtBps, remBps);

  const rawChainBoughtSol = parsePositiveSolFromLamports(w.boughtSolLamports);
  // Ignore legacy bonding-curve account-rent dust (~0.00086 SOL) stored on older WSOL/custom-quote creates.
  const chainBoughtSol = rawChainBoughtSol !== null
    && boughtBps >= 50
    && rawChainBoughtSol < 0.003
    && (rawChainBoughtSol / Math.max(0.005, boughtShare)) < 0.5
    ? null
    : rawChainBoughtSol;
  const liveBoughtSol = typeof liveH?.boughtSol === "number" && liveH.boughtSol > 0
    ? liveH.boughtSol
    : (typeof liveH?.boughtUsd === "number" && liveH.boughtUsd > 0 && solUsd > 0 ? liveH.boughtUsd / solUsd : null);
  let boughtSol = chainBoughtSol ?? liveBoughtSol;
  let boughtSolFromLiveUsd =
    chainBoughtSol === null
    && !(typeof liveH?.boughtSol === "number" && liveH.boughtSol > 0)
    && typeof liveH?.boughtUsd === "number"
    && liveH.boughtUsd > 0;
  if (boughtSol === null && boughtBps > 0) {
    const seqSol = seqBuyMap?.byPubkey?.get(w.pubkey);
    boughtSol = typeof seqSol === "number" && seqSol > 0 ? seqSol : estLaunchSolForBps(boughtBps);
    boughtSolFromLiveUsd = false;
  }

  const chainSoldSol = parsePositiveSolFromLamports(w.soldSolLamports);
  const tableSoldSol = typeof liveH?.soldSol === "number" && liveH.soldSol > 0
    ? liveH.soldSol
    : (typeof liveH?.soldUsd === "number" && liveH.soldUsd > 0 && solUsd > 0 ? liveH.soldUsd / solUsd : null);
  const tapeSoldSol = typeof liveH?.tapeSoldSol === "number" && liveH.tapeSoldSol > 0
    ? liveH.tapeSoldSol
    : (typeof liveH?.tapeSoldUsd === "number" && liveH.tapeSoldUsd > 0 && solUsd > 0 ? liveH.tapeSoldUsd / solUsd : null);
  const rawLiveSoldSol = tableSoldSol != null && tapeSoldSol != null
    ? Math.max(tableSoldSol, tapeSoldSol)
    : (tableSoldSol ?? tapeSoldSol);
  // Volume-bot wallets can sell more cumulative tokens than their peak position; divide by actual
  // sold share so repeated wash churn never artificially inflates implied exit market cap.
  const exitShareDenom = actualSoldShare > netSoldShare * 1.15
    ? actualSoldShare
    : Math.max(netSoldShare, actualSoldShare);
  const maxPlausibleExitMcapSol = Math.max(10_000, (mcSol || 100) * 100);
  const liveSoldSol = rawLiveSoldSol != null
    && chainSoldSol === null
    && exitShareDenom > 0
    && (rawLiveSoldSol / exitShareDenom) > maxPlausibleExitMcapSol
    ? null
    : rawLiveSoldSol;
  const soldSol = chainSoldSol != null && liveSoldSol != null
    ? Math.max(chainSoldSol, liveSoldSol)
    : (liveSoldSol ?? chainSoldSol);

  let holdSol = remBps === 0 ? 0 : pageHoldingSol;
  if (holdSol === null && remBps > 0) {
    holdSol = mcSol && mcSol > 0
      ? (remBps / 10_000) * mcSol
      : (boughtSol != null && boughtBps > 0 ? boughtSol * (remBps / boughtBps) : estLaunchSolForBps(remBps));
  }

  const entryMcapSol = boughtShare > 0 && boughtSol != null && boughtSol > 0 ? boughtSol / boughtShare : null;
  const entryMcapUsd = boughtSolFromLiveUsd && boughtShare > 0
    ? liveH.boughtUsd / boughtShare
    : (entryMcapSol != null && solUsd > 0 ? entryMcapSol * solUsd : null);

  const exitMcapSol = exitShareDenom > 0 && soldSol != null && soldSol > 0 ? soldSol / exitShareDenom : null;
  const soldFromLiveUsd =
    chainSoldSol === null
    && soldSol === tableSoldSol
    && !(typeof liveH?.soldSol === "number" && liveH.soldSol > 0)
    && typeof liveH?.soldUsd === "number"
    && liveH.soldUsd > 0
    && !(actualSoldShare > netSoldShare * 1.15);
  const exitMcapUsd = soldFromLiveUsd && exitShareDenom > 0
    ? liveH.soldUsd / exitShareDenom
    : (exitMcapSol != null && solUsd > 0 ? exitMcapSol * solUsd : null);

  const nowMcapUsd = (mint && S.market.mint === mint && typeof S.market.marketCapUsd === "number" && S.market.marketCapUsd > 0)
    ? S.market.marketCapUsd
    : (mcSol != null && mcSol > 0 && solUsd > 0 ? mcSol * solUsd : null);
  const isVolBot = Boolean(
    w.roles?.includes("VOLUME_BOT_CHURNER")
    || ((liveH?.tapeBuyCount ?? 0) >= 2 && (liveH?.tapeSellCount ?? 0) >= 2),
  );
  const hasSoldTokens = (remBps === 0 && boughtBps > 0) || boughtBps - remBps >= 5;
  const liveExplicitZeroSold = liveH !== null && (
    (typeof liveH.soldSol === "number" && liveH.soldSol === 0 && !(typeof liveH.tapeSoldSol === "number" && liveH.tapeSoldSol > 0))
    || (typeof liveH.soldUsd === "number" && liveH.soldUsd === 0 && !(typeof liveH.tapeSoldUsd === "number" && liveH.tapeSoldUsd > 0))
  );
  const exitAtMs = (typeof liveH?.tapeLastSellAtMs === "number" && liveH.tapeLastSellAtMs > 0)
    ? liveH.tapeLastSellAtMs
    : (hasSoldTokens && typeof w.updatedAtMs === "number" && w.updatedAtMs > 0 ? w.updatedAtMs : null);
  return {
    boughtBps,
    remBps,
    soldBps,
    boughtSol,
    soldSol,
    holdSol,
    entryMcapUsd,
    entryMcapSol,
    exitMcapUsd,
    exitMcapSol,
    nowMcapUsd,
    nowMcapSol: mcSol,
    exitAtMs,
    isVolBot,
    liveExplicitZeroSold,
  };
}

function buildScanLiveModel(full) {
  if (!full?.mint) return null;
  const mint = full.mint;
  if (scanLiveUi.mint !== mint) resetScanLiveUi(mint);
  const allW = Array.isArray(full.wallets) ? full.wallets : [];
  ensurePinnedWalletOrder(allW, mint);
  const totals = computeClusterSupplyTotals(allW, full.insiderBoughtBps, full.insiderRemainingBps, mint);
  const seqBuyMap = allW.length > 0 ? computeSequentialBuySolMap(allW) : null;
  const mcSol = currentMarketCapSol(mint);
  const brandIcon = LAUNCHERS[full.launcher]?.brand ? bm(LAUNCHERS[full.launcher].brand, 11) : "";

  const holdingWallets = allW.filter((w) => resolveHolding(w, mint).remBps > 0);
  const soldWallets = allW.filter((w) => {
    const h = resolveHolding(w, mint);
    return h.boughtBps > 0 && h.remBps === 0;
  });
  const buyerCount = allW.filter((w) => resolveHolding(w, mint).boughtBps > 0).length;

  // The Holding / Sold switch belongs to the insider list; with no insiders it is not drawn, so it cannot filter.
  const flt = allW.length ? (S.scan.wFilter ?? "all") : "all";
  const filtered = flt === "holding" ? holdingWallets : flt === "sold" ? soldWallets : allW;
  // Outside wallets that bought the moment the coin launched: listed in their own folder, never in the
  // insider counts, totals, tracker export or supply bar above.
  const sniperAll = sniperRows(full);
  const sniperShown = flt === "all" ? sniperAll : sniperAll.filter((w) => {
    const h = resolveHolding(w, mint);
    return flt === "holding" ? h.remBps > 0 : h.boughtBps > 0 && h.remBps === 0;
  });
  const grouped = new Map(WALLET_GROUP_ORDER.map((g) => [g, []]));
  for (const w of filtered) {
    const g = pinnedWalletGroup(w, mint);
    (grouped.get(g) ?? grouped.get("outside")).push(w);
  }
  for (const ws of grouped.values()) {
    ws.sort((a, b) => (scanLiveUi.rankByWallet.get(a.pubkey) ?? 1e9) - (scanLiveUi.rankByWallet.get(b.pubkey) ?? 1e9));
  }
  const hasPrimaryHolders = (grouped.get("dev")?.length ?? 0) + (grouped.get("bundle")?.length ?? 0) > 0;

  let totalBoughtSol = seqBuyMap && seqBuyMap.primaryBoughtSol > 0 ? seqBuyMap.primaryBoughtSol : estLaunchSolForBps(totals.boughtBps);
  let totalHoldSol = totals.remBps === 0 ? 0 : (mcSol ? (totals.remBps / 10_000) * mcSol : estLaunchSolForBps(totals.remBps));
  let obsSoldSolSum = 0;
  let obsSoldCount = 0;
  let hasLiveTapeChurn = false;
  const valsByPubkey = new Map();
  if (allW.length > 0) {
    let sumBought = 0;
    let fibHoldSum = 0;
    let fibHoldCount = 0;
    const primaryBuyers = allW.filter((w) => {
      const g = pinnedWalletGroup(w, mint);
      const isPureDispersalDst = w.roles?.includes("DISPERSAL_RECIPIENT") && !w.roles?.includes("CREATOR") && !w.roles?.includes("BIRTH_BUNDLE_LEG") && !w.roles?.includes("FINAL_HOLDER");
      return (g === "dev" || g === "bundle") && !isPureDispersalDst && (w.boughtBps ?? 0) > 0;
    });
    const calcSet = new Set((primaryBuyers.length > 0 ? primaryBuyers : allW.filter((w) => (w.boughtBps ?? 0) > 0)).map((w) => w.pubkey));
    for (const w of allW) {
      const vals = walletSolValues(w, seqBuyMap, mcSol, mint);
      valsByPubkey.set(w.pubkey, vals);
      const isHolding = vals.remBps > 0;
      const isSold = vals.boughtBps > 0 && vals.remBps === 0;
      const hasTrim = isHolding && vals.boughtBps - vals.remBps >= MIN_MEANINGFUL_TRIM_BPS && pctOf(vals.boughtBps) !== pctOf(vals.remBps);
      const keptRatioPct = vals.boughtBps > 0
        ? (isSold ? 0 : (!hasTrim ? 100 : Math.max(1, Math.min(99, Math.round((vals.remBps / vals.boughtBps) * 100)))))
        : 0;
      const bagFillPct = isSold ? 0 : (!hasTrim ? 100 : Math.max(8, keptRatioPct));
      recordWalletMovement(w.pubkey, vals.remBps, vals.boughtBps, bagFillPct);

      if (vals.isVolBot) hasLiveTapeChurn = true;
      if (calcSet.has(w.pubkey) && vals.boughtSol != null) sumBought += vals.boughtSol;
      const pageHoldSol = resolveHolding(w, mint).pageHoldingSol;
      if (isHolding && pageHoldSol !== null) { fibHoldSum += pageHoldSol; fibHoldCount += 1; }
      if ((isSold || hasTrim) && vals.soldSol != null && vals.soldSol > 0) {
        obsSoldSolSum += vals.soldSol;
        obsSoldCount += 1;
      }
    }
    if (sumBought > 0) totalBoughtSol = sumBought;
    if (fibHoldCount > 0 && fibHoldCount === holdingWallets.length) {
      totalHoldSol = fibHoldSum;
    }
  }

  const folders = [];
  const sigParts = [mint, flt, hasPrimaryHolders ? "1" : "0"];
  const folderSpecs = [...WALLET_GROUP_ORDER.map((g) => ({ g, ws: grouped.get(g) })), { g: "snipers", ws: sniperShown }];
  for (const { g, ws } of folderSpecs) {
    if (!ws.length) continue;
    const isSniperFolder = g === "snipers";
    const defaultClosed = g === "outside" && hasPrimaryHolders && flt === "all";
    const closed = S.scan.closed?.[g] !== undefined ? Boolean(S.scan.closed[g]) : defaultClosed;
    const fTotals = computeClusterSupplyTotals(ws, 0, 0, mint);
    let gHolding = 0;
    let gSold = 0;
    const rows = [];
    for (const w of ws) {
      const vals = valsByPubkey.get(w.pubkey) ?? walletSolValues(w, seqBuyMap, mcSol, mint);
      const { boughtBps, remBps, soldBps, boughtSol, soldSol, holdSol, entryMcapUsd, entryMcapSol, exitMcapUsd, exitMcapSol, nowMcapUsd, nowMcapSol, exitAtMs, isVolBot, liveExplicitZeroSold } = vals;
      const isHolding = remBps > 0;
      const isSold = boughtBps > 0 && remBps === 0;
      if (isHolding) gHolding += 1;
      else if (isSold) gSold += 1;
      const hasTrim = isHolding && boughtBps - remBps >= MIN_MEANINGFUL_TRIM_BPS && pctOf(boughtBps) !== pctOf(remBps);
      const effectiveSoldBps = isSold ? boughtBps : (hasTrim ? soldBps : 0);
      const keptRatioPct = boughtBps > 0
        ? (isSold ? 0 : (!hasTrim ? 100 : Math.max(1, Math.min(99, Math.round((remBps / boughtBps) * 100)))))
        : 0;
      const bagFillPct = isSold ? 0 : (!hasTrim ? 100 : Math.max(8, keptRatioPct));
      if (isSniperFolder) recordWalletMovement(w.pubkey, remBps, boughtBps, bagFillPct);
      const hasObservedExit = soldSol != null && soldSol > 0;
      const isDispersedMove = (isSold || hasTrim) && !hasObservedExit && (Boolean(w.roles?.includes("DISPERSAL_SOURCE")) || liveExplicitZeroSold);
      const stCls = isSold ? (isDispersedMove ? "" : "is-sold") : isHolding ? "is-hold" : "";
      const stText = isSold ? (isDispersedMove ? "Moved" : "Sold") : isHolding ? "Holding" : "Relay";
      const shelfItem = S.shelf.get(w.pubkey) ?? null;
      const kolItem = S.kols.get(w.pubkey) ?? null;
      const isMkt = !isSniperFolder && g !== "dev" && isMarketplaceWallet(w, shelfItem) && !(kolItem?.role === "main" && !shelfItem);
      const role = isSniperFolder ? null : walletRole(w);
      const mktInfo = isMkt ? marketplaceRoleInfo(full.launcher, shelfItem) : null;
      // A sniper is not the launcher's wallet, so it does not carry the launcher's logo.
      const subIcon = isSniperFolder ? "" : isMkt ? (mktInfo.brand ? bm(mktInfo.brand, 11) : brandIcon) : brandIcon;
      const subLabel = isSniperFolder ? "Bought the moment it launched" : isMkt ? mktInfo.label : role.label;
      const pctHtml = isSold
        ? `<span class="w-pct-from">${pctOf(boughtBps)}%</span><span class="w-pct-arr">→</span><span class="w-pct-now ${isDispersedMove ? "" : "is-sold"}">0% left</span>`
        : hasTrim
          ? `<span class="w-pct-from">${pctOf(boughtBps)}%</span><span class="w-pct-arr">→</span><span class="w-pct-now is-hold">${pctOf(remBps)}% left</span>`
          : isHolding
            ? `<span class="w-pct-now is-hold">${pctOf(remBps)}% held</span>`
            : `<span class="dim">0.0%</span>`;

      const entryMc = fmtMcap(entryMcapUsd, entryMcapSol);
      const exitMc = fmtMcap(exitMcapUsd, exitMcapSol);
      const nowMc = fmtMcap(nowMcapUsd, nowMcapSol);
      const exitWhen = fmtExitAgo(exitAtMs);
      const barTitle = `Bag left: ${keptRatioPct}% (${pctOf(remBps)}% of ${pctOf(boughtBps)}% bought)`;
      const boughtRowHtml = `<div class="w-tr">
        <span class="w-tr-k">Bought</span>
        <span class="w-tr-v">${boughtSol != null && boughtSol > 0 ? `${solMark(10)}<span class="w-tr-amt">${fmtSol(boughtSol)}</span><span class="w-tr-sep">·</span>` : ""}<span class="w-tr-sub">${pctOf(boughtBps)}%</span></span>
        <span class="w-tr-mc">${entryMc ? `@ <b>${entryMc}</b> MC` : `<span class="dim">—</span>`}</span>
      </div>`;
      const soldRowHtml = (isSold || hasTrim)
        ? isDispersedMove
          ? `<div class="w-tr">
            <span class="w-tr-k">Moved</span>
            <span class="w-tr-v"><span class="w-tr-sub">${isSold ? `all ${pctOf(boughtBps)}%` : `${pctOf(effectiveSoldBps)}%`}</span>${exitWhen ? `<span class="w-tr-sep">·</span><span class="w-tr-age">${esc(exitWhen)}</span>` : ""}</span>
            <span class="w-tr-mc">${isSold ? "transferred" : `${pctOf(remBps)}% left`}</span>
          </div>`
          : `<div class="w-tr">
            <span class="w-tr-k is-sold">Sold</span>
            <span class="w-tr-v">${hasObservedExit ? `${solMark(10)}<span class="w-tr-amt is-sold">${fmtSol(soldSol)}</span><span class="w-tr-sep">·</span>` : ""}<span class="w-tr-sub">${isSold ? `all ${pctOf(boughtBps)}%` : `${pctOf(effectiveSoldBps)}%`}</span>${exitWhen ? `<span class="w-tr-sep">·</span><span class="w-tr-age">${esc(exitWhen)}</span>` : ""}</span>
            <span class="w-tr-mc is-sold">${hasObservedExit && exitMc ? `@ <b>${exitMc}</b> MC` : (isSold ? "0% left" : `${pctOf(remBps)}% left`)}</span>
          </div>`
        : "";
      const leftRowHtml = isHolding
        ? `<div class="w-tr">
          <span class="w-tr-k is-hold">Left</span>
          <span class="w-tr-v">${holdSol != null ? `${solMark(10)}<span class="w-tr-amt is-hold">${fmtSol(holdSol)}</span><span class="w-tr-sep">·</span>` : ""}<span class="w-tr-sub">${hasTrim ? `${pctOf(remBps)}%` : `all ${pctOf(remBps)}%`}</span></span>
          <span class="w-tr-mc is-hold">${nowMc ? `now <b>${nowMc}</b> MC` : `${keptRatioPct}% kept`}</span>
        </div>`
        : "";
      const volTag = isVolBot ? `<span class="w-vol-tag" title="Repeated buy/sell volume churn">Vol bot</span>` : "";
      const kolTag = kolItem
        ? `<span class="w-kol-tag ${kolItem.role === "side" ? "is-side" : "is-main"}" title="${esc(`${kolItem.displayName} (${kolItem.role === "side" ? `100% KOL Side H${kolItem.hop || 1}` : "KOL Main"}) · ${kolItem.proofSummary || ""}`)}">${esc(kolItem.displayName)} · ${kolItem.role === "side" ? "SIDE" : "KOL"}</span>`
        : "";
      const stateBadge = `<span class="w-state ${stCls}">${walletStateIcon(stCls)}${stText}</span>`;
      const badgesHtml = `${stateBadge}${kolTag}${volTag}`;
      const tradesHtml = `${boughtRowHtml}${soldRowHtml}${leftRowHtml}`;
      const compact = boughtBps === 0;
      rows.push({
        pubkey: w.pubkey,
        compact,
        isMkt,
        subIcon,
        subLabel,
        badgesHtml,
        pctHtml,
        barTitle,
        showGhost: isSold || hasTrim,
        bagFillPct,
        keptRatioPct,
        stCls,
        tradesHtml,
      });
    }
    sigParts.push(`${g}:${closed ? "c" : "o"}:${closed ? "" : rows.map((r) => `${r.pubkey}:${r.compact ? "1" : "0"}`).join(",")}`);
    const sumCls = fTotals.boughtBps > 0 && fTotals.remBps === 0 ? "is-sold" : fTotals.remBps > 0 ? "is-hold" : "";
    const countMeta = gHolding > 0 && gSold > 0 ? `${gHolding} hold · ${gSold} sold` : `${ws.length}`;
    folders.push({
      g,
      closed,
      cap: WALLET_FOLDERS[g].hint ?? "",
      countMeta,
      sumHtml: `${pctOf(fTotals.boughtBps)}% <span class="dim">→</span> <b class="${sumCls}">${pctOf(fTotals.remBps)}%</b>`,
      rows,
    });
  }

  return {
    mint,
    allCount: allW.length,
    holdingCount: holdingWallets.length,
    soldCount: soldWallets.length,
    buyerCount,
    boughtBps: totals.boughtBps,
    remBps: totals.remBps,
    soldBps: totals.soldBps,
    totalBoughtSol,
    totalHoldSol,
    obsSoldSolSum,
    obsSoldCount,
    hasLiveTapeChurn,
    sniperCount: sniperAll.length,
    folders,
    domSig: sigParts.join("|"),
  };
}

function scan() {
  const sc = S.scan;
  const terminal = TERMINALS[S.page.host] ?? null;
  const search = `
    <form class="s-search" data-form="scan">
      <div class="field sm">${I("search", "s12")}<input id="q-mint" placeholder="Paste a coin address or link" autocomplete="off" spellcheck="false" /></div>
      <button class="btn xs" type="submit">Scan</button>
    </form>`;

  if (!sc.mint) return { body: `
    <div class="empty" style="padding-top:8px">
      <h2>No coin on this page</h2>
      <p>Open a coin on Axiom, Terminal, Photon or pump.fun and its launch shows up here. Or paste its address.</p>
    </div>
    ${search}
    ${sc.pick.length > 1 ? pickList() : ""}` };

  const v = verdict();
  const sym = coinSymbol();
  const rawName = v?.name ? String(v.name).trim() : "";
  const showName = Boolean(rawName && (!sym || rawName.toLowerCase() !== sym.toLowerCase()));
  const imgUrl = v?.imageUrl ?? (sc.mint ? `/public/token-image/${sc.mint}` : null);
  const venueMeta = v && !isUntraced(v)
    ? `${venueLabel(v.venue)}${v.birthSlot ? ` · Slot ${num(v.birthSlot)}` : ""} · ${COVERAGE[v.coverage]?.label ?? ""}`
    : sc.source === "page" ? (terminal ? `on ${terminal}` : "on this page") : "pasted";
  const head = `
    <div class="s-head">
      <div class="s-id">
        ${coinAvatarEl({ mint: sc.mint, symbol: sym, name: rawName, imageUrl: imgUrl }, "sm")}
        <div class="s-id-main">
          ${sym ? `<span class="s-sym">$${esc(sym)}</span>` : ""}
          ${showName ? `<span class="s-name" title="${esc(rawName)}">${esc(rawName)}</span>` : ""}
          <span class="addr">${ext(LINKS.token(sc.mint), sym ? short(sc.mint) : short(sc.mint, 6, 6), "mono alink")}${copyBtn(sc.mint, "Copy coin address")}</span>
        </div>
        ${v && !isUntraced(v)
          ? `<span class="s-venue" title="${esc(venueMeta)}">${venueMark(v.venue, 11)}${esc(venueLabel(v.venue))}</span>`
          : `<span class="dim" style="font-size:11px;flex:none">${sc.source === "page" ? (terminal ? `on ${terminal}` : "on page") : "pasted"}</span>`}
      </div>
      ${search}
      ${sc.pick.length > 1 && sc.source === "page" ? pickList() : ""}
    </div>`;

  if (sc.loading && !v) return { body: `${head}<div class="a-stage s-card"><span class="lbl">Launched by</span><span class="skel" style="width:60%;height:18px"></span><span class="skel" style="width:100%;height:3px"></span></div>` };
  if (!v) return { body: `${head}${errEl(sc.error || "Couldn't check this coin. Try again.")}` };

  if (v.coverage === "retry_pending") return { body: `${head}
    <div class="a-stage s-card">
      <span class="lbl">Launched by</span>
      <span class="s-verd">Tracing…</span>
      <span class="ink2" style="font-size:11.5px">Reading this coin's first block to find who bundled it (~20s).</span>
      <span class="skel" style="width:100%;height:3px"></span>
    </div>${errEl(sc.error)}` };

  if (v?.notLaunchpadToken === true) return {
    body: `${head}
    <div class="a-stage s-card">
      <span class="lbl">Token status</span>
      <span class="s-verd">Not a launchpad token</span>
      <span class="ink2" style="font-size:11.5px">This mint was not created on a supported Solana launchpad, so there is no launch bundle to trace.</span>
    </div>${errEl(sc.error)}`,
  };

  if (isUntraced(v)) return {
    body: `${head}
    <div class="a-stage s-card">
      <span class="lbl">Launched by</span>
      <span class="s-verd">Not traced yet</span>
      <span class="ink2" style="font-size:11.5px">An older launch we haven't traced. A cold scan reads its first block in ~20s.</span>
    </div>${errEl(sc.error)}`,
    foot: paid()
      ? `<span class="dim" style="font-size:11px">${coldLeft() ?? "—"} cold scans left today</span><span class="sp"></span><button class="btn sm" data-act="cold" ${sc.unlocking || coldLeft() === 0 ? "disabled" : ""}>${I("cold", "s12")}${sc.unlocking ? "Starting…" : "Cold scan"}</button>`
      : `<span class="dim" style="font-size:11px">Cold scans need a paid plan or trial</span><span class="sp"></span>${ext(LINKS.pricing, `${I("sparkle", "s12")}See plans`, "btn sm")}`,
  };

  const L = LAUNCHERS[v.launcher] ?? LAUNCHERS.UNKNOWN_BUNDLER;
  const n = walletCount(v);
  const conf = CONFIDENCE[confidenceBucket(v.confidence ?? 0)];
  const launchPlat = resolveLaunchPlatform(v);
  const full = sc.full;
  const model = full ? (activeScanModel?.mint === full.mint ? activeScanModel : buildScanLiveModel(full)) : null;
  const allW = Array.isArray(full?.wallets) ? full.wallets : [];
  const hasLiveTapeChurn = model ? model.hasLiveTapeChurn : false;
  const mergedFlags = hasLiveTapeChurn && !(v.flags ?? []).includes("WASH_VOLUME")
    ? [...(v.flags ?? []), "WASH_VOLUME"]
    : (v.flags ?? []);
  const flags = mergedFlags.filter((f) => !LAUNCH_PLATFORM_FLAGS[f] && FLAGS[f]);
  const bundleHoldingW = model ? model.holdingCount : 0;
  const bundleSoldW = model ? model.soldCount : 0;
  const buyerCount = model ? model.buyerCount : 0;
  const boughtBps = model ? model.boughtBps : (v.insiderBoughtBps ?? 0);
  const remBps = model ? model.remBps : (v.insiderRemainingBps ?? 0);
  const soldBps = model ? model.soldBps : Math.max(0, boughtBps - remBps);
  const heldPctOfBought = boughtBps > 0 ? Math.round((remBps / boughtBps) * 100) : 0;
  const soldPctOfBought = boughtBps > 0 ? Math.max(0, 100 - heldPctOfBought) : 0;
  const allSold = L.bundled && boughtBps > 0 && remBps === 0;
  const stillHolding = remBps > 0;
  const mcSol = currentMarketCapSol(sc.mint);
  const totalBoughtSol = model ? model.totalBoughtSol : estLaunchSolForBps(boughtBps);
  const totalHoldSol = model ? model.totalHoldSol : (remBps === 0 ? 0 : (mcSol ? (remBps / 10_000) * mcSol : estLaunchSolForBps(remBps)));
  const obsSoldSolSum = model ? model.obsSoldSolSum : 0;
  const obsSoldCount = model ? model.obsSoldCount : 0;
  const soldSubHtml = obsSoldCount > 0 && obsSoldSolSum > 0
    ? `${solMark(11)}${fmtSol(obsSoldSolSum)}${obsSoldCount < bundleSoldW ? "+" : ""} SOL`
    : full
      ? `${bundleSoldW} of ${buyerCount || allW.length} out`
      : `${soldPctOfBought}% exited`;
  const shortLead = L.bundled
    ? n ? `${n} wallet${n === 1 ? "" : "s"}` : "Bundled"
    : launchPlat
      ? `via ${esc(launchPlat.label)}`
      : n > 1 ? `${n} linked wallets` : "Creator only";
  const statusTag = !L.bundled
    ? `<span class="s-status" data-scan-status><i class="s-dot"></i>Organic</span>`
    : allSold
      ? `<span class="s-status is-sold" data-scan-status><i class="s-dot"></i>Exited</span>`
      : full
        ? `<span class="s-status is-hold" data-scan-status><i class="s-dot"></i>${bundleHoldingW} holding · ${bundleSoldW} out</span>`
        : `<span class="s-status is-hold" data-scan-status><i class="s-dot"></i>${heldPctOfBought}% held</span>`;

  const stage = `
    <div class="a-stage s-card" data-scan-stage="${esc(sc.mint)}">
      <div class="s-card-top">
        <div class="s-verd-row">
          ${!L.bundled && launchPlat?.brand ? bm(launchPlat.brand, 18) : launcherMark(v.launcher, 18)}
          <span class="s-verd">${esc(L.label)}</span>
          <span class="s-lead">· ${shortLead}</span>
        </div>
        ${statusTag}
      </div>
      ${boughtBps > 0 ? `
      <div class="s-metrics">
        <div class="s-m">
          <span class="s-m-lbl">Holding now</span>
          <span class="s-m-val ${allSold ? "is-sold" : stillHolding ? "is-hold" : ""}" data-live-held>${pctOf(remBps)}%</span>
          <span class="s-m-sol ${allSold ? "is-sold" : ""}" data-live-held-sol>${allSold ? "Exited" : `${solMark(11)}${fmtSol(totalHoldSol)} SOL`}</span>
        </div>
        <div class="s-m">
          <span class="s-m-lbl">Bundle bought</span>
          <span class="s-m-val" data-live-bought>${pctOf(boughtBps)}%</span>
          <span class="s-m-sol" data-live-bought-sol>${solMark(11)}${fmtSol(totalBoughtSol)} SOL</span>
        </div>
        <div class="s-m">
          <span class="s-m-lbl">Sold / out</span>
          <span class="s-m-val ${soldBps > 0 ? "is-sold" : ""}" data-live-sold>${pctOf(soldBps)}%</span>
          <span class="s-m-sol" data-live-sold-sol>${soldSubHtml}</span>
        </div>
      </div>
      <div class="s-bar-wrap">
        <div class="s-bar" aria-label="Bundle supply remaining vs sold">
          <i class="s-bar-hold" style="width:${heldPctOfBought}%"></i>
          <i class="s-bar-sold" style="width:${soldPctOfBought}%"></i>
        </div>
      </div>` : ""}
      <div class="s-facts">
        <span>Dev <b ${full ? "" : `class="dim" title="Unlock to see"`}>${full ? `${pctOf(full.devBuyBps)}%` : "—"}</b></span>
        <span aria-hidden="true">·</span>
        <span>Repeat <b>${repeatShort(v)}</b></span>
        <span aria-hidden="true">·</span>
        <span title="${v.birthSlot ? `Slot ${num(v.birthSlot)}` : ""}"><b>${esc(COVERAGE[v.coverage]?.short ?? "—")}</b></span>
        <span class="sp"></span>
        ${launchPlat
          ? `<span class="chip acc">${launchPlat.brand ? bm(launchPlat.brand, 11) : ""}${esc(launchPlat.label)}</span>`
          : `<span class="ink2" style="display:inline-flex;align-items:center;gap:4px;font-size:10.5px">${sig(conf.bars)}${conf.label}</span>`}
      </div>
      ${flags.length ? `<div class="s-flags" data-scan-flags>${flags.map((f) => `<span class="chip ${FLAGS[f].tone === "danger" ? "dng" : FLAGS[f].tone === "warn" ? "warn" : ""}">${I("flag", "s12")}${FLAGS[f].label}</span>`).join("")}</div>` : `<div class="s-flags" data-scan-flags style="display:none"></div>`}
    </div>`;

  let roster = "";
  let foot = "";
  if (full) {
    roster = rosterEl(full, model);
    const ex = full.trackerExport;
    const watching = S.watch.has(full.mint) && !S.muted.has(full.mint);
    foot = `
      <span class="dim" style="font-size:11px">Send ${full.wallets.length} to</span>
      <button class="btn sm" data-act="tracker" data-k="axiom" ${ex?.axiom?.length ? "" : "disabled"}>${termMark("Axiom", 13)}Axiom</button>
      <button class="btn ghost sm" data-act="tracker" data-k="padre" ${ex?.padre?.length ? "" : "disabled"}>${termMark("Terminal", 13)}Terminal</button>
      <span class="sp"></span>
      ${paid() ? `<span class="ink2 lm" style="font-size:11px">${I("eye", "s12")}Watch exits</span>${sw("watch", "Watch exits", watching)}` : ""}`;
  } else if (paid()) {
    roster = sc.unlocking ? `<div class="f-wrap"><div class="a-sec"><h3>${I("users", "s12")}Insider wallets</h3></div><div class="rows">${skelRows(4)}</div></div>` : "";
    const left = unlocksLeft();
    foot = `
      <span class="dim" style="font-size:11px">${left == null ? "" : `${left} unlock${left === 1 ? "" : "s"} left today`}</span><span class="sp"></span>
      <button class="btn sm" data-act="unlock" ${sc.unlocking || left === 0 ? "disabled" : ""}>${I("unlock", "s12")}${sc.unlocking ? "Unlocking…" : `Unlock ${n > 1 ? `${n} wallets` : "wallets"}`}</button>`;
  } else {
    roster = `
      <div class="lock">
        <h2>${I("lock")}See the ${n > 1 ? `${n} ` : ""}insider wallets</h2>
        <p class="note">A paid plan or trial shows every insider wallet, watches live sells, and unlocks tracker export on Pro and Apex.</p>
      </div>`;
    foot = `<span class="dim" style="font-size:11px">Free plan · quick checks only</span><span class="sp"></span>${ext(LINKS.pricing, `${I("sparkle", "s12")}See plans`, "btn sm")}`;
  }
  return { body: `${head}${stage}${errEl(sc.error)}${roster}`, foot };
}

function pickList() {
  return `<div class="mint-pick" aria-label="Other coins on this page">${S.scan.pick.slice(0, 4).map((m) => `<button class="chip ${m === S.scan.mint ? "acc" : ""}" data-act="pickMint" data-k="${m}"><span class="mono" style="font-size:10.5px">${short(m)}</span></button>`).join("")}</div>`;
}

function walletStateIcon(kind) {
  if (kind === "is-hold") {
    return `<svg class="w-state-ic" viewBox="0 0 10 10" aria-hidden="true"><rect x="1" y="1" width="8" height="8" rx="2.2" fill="currentColor" fill-opacity="0.22"/><rect class="w-state-core" x="3.2" y="3.2" width="3.6" height="3.6" rx="1"/></svg>`;
  }
  if (kind === "is-sold") {
    return `<svg class="w-state-ic" viewBox="0 0 10 10" aria-hidden="true"><rect x="1" y="1" width="8" height="8" rx="2.2" fill="currentColor" fill-opacity="0.18"/><rect class="w-state-core" x="2.9" y="4.35" width="4.2" height="1.3" rx="0.65"/></svg>`;
  }
  return `<svg class="w-state-ic" viewBox="0 0 10 10" aria-hidden="true"><rect x="1" y="1" width="8" height="8" rx="2.2" fill="currentColor" fill-opacity="0.15"/><circle cx="5" cy="5" r="1.45" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`;
}

function rosterEl(v, precomputedModel = null) {
  const all = Array.isArray(v.wallets) ? v.wallets : [];
  const noInsidersHtml = `<div class="a-sec"><h3>${I("users", "s12")}Insider wallets</h3><span class="dim">0</span></div><div class="note">No insider wallets on this launch.</div>`;
  const model = all.length || sniperRows(v).length ? (precomputedModel ?? buildScanLiveModel(v)) : null;
  if (!model) {
    return `<div class="f-wrap" data-scan-roster="${esc(v.mint)}">${noInsidersHtml}</div>`;
  }
  const flt = S.scan.wFilter ?? "all";
  const sections = model.folders.map((folder) => {
    const rowsHtml = folder.closed ? "" : `<div class="f-rows">${folder.rows.map((r) => {
      if (r.compact) {
        return `<div class="w-item is-compact" data-wallet="${esc(r.pubkey)}" data-compact="1">
          <div class="w-head-row">
            <span class="w-id">
              <span class="w-top">${addrLink(r.pubkey)}<span data-w-badges>${r.badgesHtml}</span></span>
              <span class="w-sub${r.isMkt ? " is-mkt" : ""}">${r.subIcon}<span>${esc(r.subLabel)}</span></span>
            </span>
            <span class="w-pct-line">${r.pctHtml}</span>
          </div>
        </div>`;
      }
      return `<div class="w-item" data-wallet="${esc(r.pubkey)}" data-compact="0">
        <div class="w-head-row">
          <span class="w-id">
            <span class="w-top">${addrLink(r.pubkey)}<span data-w-badges>${r.badgesHtml}</span></span>
            <span class="w-sub${r.isMkt ? " is-mkt" : ""}">${r.subIcon}<span>${esc(r.subLabel)}</span></span>
          </span>
          <span class="w-bag-col">
            <span class="w-pct-line">${r.pctHtml}</span>
            <span class="w-bag-row" title="${esc(r.barTitle)}">
              <span class="w-bag-bar" role="img" aria-label="${esc(r.barTitle)}">
                <i class="w-bag-ghost" style="opacity:${r.showGhost ? 1 : 0}"></i>
                <i class="w-bag-fill" style="width:${r.bagFillPct}%"></i>
              </span>
              <span class="w-bag-pct ${r.stCls}">${r.keptRatioPct}%</span>
            </span>
          </span>
        </div>
        <div class="w-trades">${r.tradesHtml}</div>
      </div>`;
    }).join("")}</div>`;
    return `
      <div class="f-sec${folder.closed ? " is-closed" : ""}" data-folder="${folder.g}">
        <button type="button" class="f-hd" data-act="folder" data-k="${folder.g}" aria-expanded="${!folder.closed}"${folder.cap ? ` title="${esc(folder.cap)}"` : ""}>
          ${folderMark(folder.g)}
          <span class="f-hd-t">${esc(WALLET_FOLDERS[folder.g].label)}</span>
          <span class="f-hd-n">${folder.countMeta}</span>
          <span class="sp"></span>
          <span class="f-hd-sum">${folder.sumHtml}</span>
          ${I("chevronDown", "s12 f-chev")}
        </button>
        ${folder.cap && !folder.closed ? `<p class="f-cap">${esc(folder.cap)}</p>` : ""}
        ${rowsHtml}
      </div>`;
  }).join("");

  if (!all.length) {
    // No insiders, but outside snipers were there at launch: say so, then list them.
    return `
  <div class="f-wrap" data-scan-roster="${esc(v.mint)}">
    ${noInsidersHtml}
    <div class="f-list">${sections}</div>
  </div>`;
  }

  return `
  <div class="f-wrap" data-scan-roster="${esc(v.mint)}">
    <div class="f-bar">
      <div class="a-sec"><h3>${I("users", "s12")}Bundle wallets</h3><span class="dim" data-roster-total>${model.allCount}</span></div>
      <span class="sp"></span>
      <div class="ttog">
        <button aria-pressed="${flt === "all"}" data-act="wFilter" data-k="all">All ${model.allCount}</button>
        <button aria-pressed="${flt === "holding"}" data-act="wFilter" data-k="holding"><span class="f-dot is-hold"></span>Holding ${model.holdingCount}</button>
        <button aria-pressed="${flt === "sold"}" data-act="wFilter" data-k="sold"><span class="f-dot is-sold"></span>Sold ${model.soldCount}</button>
      </div>
    </div>
    <div class="f-list">${sections || `<div class="note" style="padding:8px 0">No wallets match this filter.</div>`}</div>
  </div>`;
}

/* ============================================================ LIVE */
function activeWatch() {
  const now = Date.now();
  return api.unlockedToday().filter((u) => !u.pending && (u.watchUntilMs == null || u.watchUntilMs > now));
}
const statusOf = (w) => {
  if (!w?.boughtBps) return null;
  const r = w.remainingBps / w.boughtBps;
  return r < 0.6 ? ["Dumping", "dump"] : r < 0.9 ? ["Selling", "sell"] : ["Holding", "hold"];
};

function liveScreen() {
  const L = S.live;
  const tabs = `<div class="utabs" role="tablist" style="height:32px">
    <button role="tab" aria-selected="${L.tab === "deploys"}" data-act="liveTab" data-k="deploys">${I("pulse", "s12")}Live launches</button>
    <button role="tab" aria-selected="${L.tab === "watching"}" data-act="liveTab" data-k="watching">${I("eye", "s12")}Watching <span class="n">${activeWatch().length} active</span></button></div>`;
  const snap = L.shown ?? L.snapshot;
  const venues = snap ? [...new Set(snap.recentDeploys.map((c) => c.venue))].slice(0, 4) : [];
  const head = `
    <div style="display:flex;flex-direction:column;gap:8px;margin-top:-4px">
      <div style="display:flex;align-items:center;border-bottom:1px solid var(--line)">${tabs}<span class="sp"></span>${L.tab === "deploys" ? `<span class="dim" style="display:flex;align-items:center;gap:6px;font-size:11px"><span class="dot ${L.paused ? "idle" : ""}"></span>${L.paused ? "Paused" : L.status === "live" ? "Live" : "Every 3s"}</span>` : ""}</div>
      ${L.tab === "deploys" && venues.length > 1 ? `<div class="ttog" style="gap:12px">${["all", ...venues].map((v) => `<button class="lm" aria-pressed="${L.venue === v}" data-act="venue" data-k="${v}">${v === "all" ? "" : venueMark(v, 12)}${v === "all" ? "All" : esc(venueLabel(v))}</button>`).join("")}</div>` : ""}
    </div>`;

  if (L.tab === "deploys") {
    const t = snap?.totals;
    const cards = snap ? snap.recentDeploys.filter((c) => L.venue === "all" || c.venue === L.venue) : null;
    const rows = !cards ? deploySkelRows(6) : cards.length ? cards.map((c) => {
      const sym = c.symbol ? String(c.symbol).replace(/^\$+/, "").trim() : "";
      const rawName = c.name ? String(c.name).trim() : "";
      const showName = Boolean(rawName && (!sym || rawName.toLowerCase() !== sym.toLowerCase()));
      const idTop = sym
        ? `<span class="d-sym">$${esc(sym)}</span>${showName ? `<span class="d-name">${esc(rawName)}</span>` : ""}`
        : rawName
          ? `<span class="d-sym">${esc(rawName)}</span>${c.mint ? `<span class="d-name mono">${short(c.mint)}</span>` : ""}`
          : `<span class="d-sym mono">${short(c.mint)}</span>`;
      const rowTitle = `${sym ? `$${sym}` : rawName || short(c.mint)}${sym && showName ? ` · ${rawName}` : ""} · ${venueLabel(c.venue)} · ${launcherLabel(c.launcher)}`;
      const org = c.launcher === "ORGANIC";
      const lnchText = c.launcher === "UNKNOWN_BUNDLER" ? "Bundled" : launcherLabel(c.launcher);
      const [subText, subDanger] = deploySubline(c);
      const wlts = wltsCount(c.coarseNodeCountBucket) || "1";
      const wltsTitle = wlts === "1" ? "1 wallet" : `${wlts} wallets`;
      const inner = `
        <span class="d-coin">
          ${coinAvatarEl(c)}
          <span class="d-meta">
            <span class="d-top">${idTop}</span>
            <span class="d-sub">${venueMark(c.venue, 11)}<span class="d-sub-v">${esc(venueLabel(c.venue))}</span><span class="dim" aria-hidden="true">·</span><span class="dim mono" style="flex:none" data-age="${c.detectedAtMs}">${ageShort(c.detectedAtMs)}</span></span>
          </span>
        </span>
        <span class="d-lnch-col">
          <span class="d-lnch-top${org ? " org" : ""}">${launcherMark(c.launcher, 12)}<span>${esc(lnchText)}</span></span>
          <span class="d-lnch-sub${subDanger ? " dng" : ""}">${esc(subText)}</span>
        </span>
        <span class="d-num-col">
          <span class="d-pct${org ? " org" : ""}">${c.roundedClusterBoughtPct}%</span>
          <span class="d-wlts" title="${esc(wltsTitle)}">${I("wallet", "s11")}<span>${esc(wlts)}</span></span>
        </span>`;
      return c.mint
        ? `<button type="button" class="row d-row" data-act="openMint" data-k="${esc(c.mint)}" title="${esc(rowTitle)}">${inner}</button>`
        : `<div class="row d-row" title="${esc(rowTitle)}">${inner}</div>`;
    }).join("") : `<div class="note" style="padding:12px 0">No launches${L.venue === "all" ? "" : ` on ${esc(venueLabel(L.venue))}`} in the last few minutes.</div>`;
    return {
      body: `${head}
        <div class="rows" id="live-list">
          <div class="row hd d-hd"><span>Coin</span><span>Launcher</span><span class="num">Bought</span></div>
          ${rows}
        </div>
        ${L.feedError && !snap ? errEl("Couldn't load the launch feed. Retrying.") : ""}`,
      foot: `<span class="dim" style="font-size:11px">${t ? `${num(t.launchesLast5m)} launches in 5 min · ${t.bundledSharePctRounded}% bundled` : "Loading launches…"}</span><span class="sp"></span>
        <button class="btn ghost sm" data-act="pause">${I(L.paused ? "play" : "pause", "s12")}${L.paused ? `Resume${L.held ? ` · ${L.held} new` : ""}` : "Pause"}</button>`,
    };
  }

  if (!paid()) return {
    body: `${head}<div class="lock"><h2>${I("lock")}Live exits need a paid plan</h2><p class="note">Unlock a coin and snitchx watches its insider wallets, then tells you the moment they start selling.</p></div>`,
    foot: `<span class="sp"></span>${ext(LINKS.pricing, `${I("sparkle", "s12")}See plans`, "btn sm")}`,
  };

  const list = activeWatch();
  const baton = L.baton && plan() === "apex" && Date.now() - L.baton.detectedAtMs < 10 * 60_000 ? L.baton : null;
  const feedByMint = new Map((S.live.snapshot?.recentDeploys ?? []).map((c) => [c.mint, c]));
  const scanV = verdict();
  return {
    body: `${head}
      ${baton ? `
      <div class="a-stage" style="padding:10px 12px;gap:0;background:var(--sel);box-shadow:none">
        <div style="display:grid;grid-template-columns:16px 1fr auto;gap:8px;align-items:start">
          <span class="acc" style="margin-top:1px">${I("bolt")}</span>
          <div style="display:flex;flex-direction:column;gap:2px;min-width:0">
            <span><b style="font-weight:500">A launch looks close</b> <span class="chip plan" style="height:16px;font-size:9.5px">APEX</span></span>
            <span class="ink2" style="font-size:11.5px">${baton.candidateWalletCount} wallet${baton.candidateWalletCount === 1 ? "" : "s"} staged together, the way bundled launches start.</span>
          </div>
          <span class="dim" style="font-size:11px" data-age="${baton.detectedAtMs}">${ageShort(baton.detectedAtMs)}</span>
        </div>
      </div>` : ""}
      ${list.length ? `<div class="rows">
        <div class="row hd w-hd"><span>Coin</span><span>Launcher</span><span class="num">Holding</span></div>
        ${list.map((u) => {
          const w = S.watch.get(u.mint);
          const feed = feedByMint.get(u.mint);
          const fromScan = u.mint === S.scan.mint ? scanV : null;
          const rawSym = u.symbol ?? (u.mint === S.scan.mint ? coinSymbol() : null) ?? feed?.symbol ?? null;
          const sym = rawSym ? String(rawSym).replace(/^\$+/, "").trim() : "";
          const rawName = String(u.name ?? fromScan?.name ?? feed?.name ?? "").trim();
          const showName = Boolean(rawName && (!sym || rawName.toLowerCase() !== sym.toLowerCase()));
          const venue = u.venue ?? fromScan?.venue ?? feed?.venue ?? null;
          const launcher = u.launcher ?? w?.launcher ?? fromScan?.launcher ?? feed?.launcher ?? null;
          const imageUrl = u.imageUrl ?? fromScan?.imageUrl ?? feed?.imageUrl ?? (u.mint ? `/public/token-image/${u.mint}` : null);
          const st = S.muted.has(u.mint) ? ["Muted", "wait"] : statusOf(w) ?? ["Waiting", "wait"];
          const idTop = sym
            ? `<span class="d-sym">$${esc(sym)}</span>${showName ? `<span class="d-name">${esc(rawName)}</span>` : ""}`
            : rawName
              ? `<span class="d-sym">${esc(rawName)}</span><span class="d-name mono">${short(u.mint)}</span>`
              : `<span class="d-sym mono">${short(u.mint)}</span>`;
          const lnchText = launcher === "UNKNOWN_BUNDLER" ? "Bundled" : launcher ? launcherLabel(launcher) : "—";
          const rowTitle = `${sym ? `$${sym}` : rawName || short(u.mint)}${sym && showName ? ` · ${rawName}` : ""}${venue ? ` · ${venueLabel(venue)}` : ""}${launcher ? ` · ${launcherLabel(launcher)}` : ""}`;
          return `<button type="button" class="row d-row w-row" data-act="openMint" data-k="${esc(u.mint)}" title="${esc(rowTitle)}">
            <span class="d-coin">
              ${coinAvatarEl({ mint: u.mint, symbol: sym, name: rawName, imageUrl })}
              <span class="d-meta">
                <span class="d-top">${idTop}</span>
                <span class="d-sub">${venue ? `${venueMark(venue, 11)}<span class="d-sub-v">${esc(venueLabel(venue))}</span>` : `<span class="dim mono">${short(u.mint)}</span>`}</span>
              </span>
            </span>
            <span class="d-lnch-col">
              <span class="d-lnch-top${launcher === "ORGANIC" ? " org" : ""}">${launcher ? launcherMark(launcher, 12) : ""}<span>${esc(lnchText)}</span></span>
              <span class="d-lnch-sub"><span class="st ${st[1]} w-st">${st[0]}</span></span>
            </span>
            <span class="d-num-col">
              <span class="w-pct">${w?.boughtBps ? `${pctOf(w.boughtBps)}% <span class="dim">→</span> <b class="${st[1] === "dump" ? "dng" : ""}">${pctOf(w.remainingBps)}%</b>` : `<span class="dim">—</span>`}</span>
              <span class="w-meter-row">${w?.boughtBps ? `<span class="w-mm">${meter(w.remainingBps, w.boughtBps, "thin")}</span>` : ""}</span>
            </span>
          </button>`;
        }).join("")}
      </div>` : `<div class="empty"><h2>Nothing watched yet</h2><p>Unlock a coin's wallets on Scan and it shows up here while its watch window is open.</p></div>`}
      <p class="note">${list.length ? "Insider holdings update the moment they change. " : ""}You get a ping when insiders start selling.</p>`,
    foot: `<span class="ink2 lm" style="font-size:11px">${I("bell", "s12")}Notify me on dumps</span>${sw("exitAlerts", "Notify me on dumps", S.settings.exitAlerts)}<span class="sp"></span><button class="btn ghost sm" data-act="screen" data-k="scan">${I("plus", "s12")}Add coin</button>`,
  };
}

/* ============================================================ WALLETS */
const SOURCE_TABS = ["all", ...Object.keys(SOURCES)];
const TIERS = [["all", "All tiers"], ["tier2", "T2"], ["tier1", "T1"], ["tier0", "T0"]];
const WCOLS = "grid-template-columns:14px 76px minmax(0,1fr) 28px 34px 22px 56px;column-gap:5px;font-size:12px";

function wallets() {
  if (!canExport()) return {
    body: `<div class="lock" style="padding-top:6px"><h2>${I("lock")}Unmasked wallets come with Pro</h2><p class="note">Aged wallets we've caught staging for launches: who funded them, how old they are and whether they've been picked up. Send them to your Axiom or Terminal tracker in one go.</p></div>`,
    foot: `${ext(LINKS.kols, `${I("external", "s12")}KOL Directory`, "lnk lm")}<span class="sp"></span>${ext(LINKS.pricing, `${I("sparkle", "s12")}See Pro`, "btn sm")}`,
  };
  const W = S.wallets;
  const d = W.data;
  const rows = d?.items ?? [];
  const all = rows.length && rows.every((w) => W.sel.has(w.pubkey));
  const now = Date.now();
  const table = !d && W.loading ? skelRows(8, [10, 70, 90]) : rows.length ? rows.map((w) => {
    const on = W.sel.has(w.pubkey);
    const age = w.fundedAtIso ? `${Math.max(0, Math.floor((now - Date.parse(w.fundedAtIso)) / 86_400_000))}d` : "—";
    return `<div class="row ${on ? "on" : ""}" style="${WCOLS}">
      <span><button class="cb" role="checkbox" aria-checked="${on}" aria-label="Select ${short(w.pubkey)}" data-act="sel" data-k="${w.pubkey}"></button></span>
      <span class="addr">${ext(LINKS.wallet(w.pubkey), short(w.pubkey), "mono alink")}</span>
      <span class="cex" title="${esc(sourceLabel(w.fundingSource))}">${sourceMark(w.fundingSource, 14)}<span style="overflow:hidden;text-overflow:ellipsis">${esc(sourceLabel(w.fundingSource))}</span></span>
      <span class="num">${age}</span><span class="num">${(w.nativeLamports / 1e9).toFixed(2)}</span><span class="num ink2">${w.txCount}</span>
      <span class="num ${w.state === "ready" ? "acc" : "dim"}">${WALLET_STATE[w.state] ?? w.state}</span>
    </div>`;
  }).join("") : `<div class="note" style="padding:16px 0">No wallets match. Loosen a filter.</div>`;
  return {
    body: `
    <div style="display:flex;flex-direction:column;gap:8px;margin-top:-2px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0">
        <div style="display:flex;flex-direction:column;gap:2px;min-width:0">
          <h3 class="lm" style="margin:0;font:500 15px var(--f-head)">${I("wallet")}Unmasked wallets</h3>
          ${d ? `<span class="dim" style="font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${num(d.kpis.readyCount)} aged wallets on shelf</span>` : ""}
        </div>
        <span style="flex:none">${ext(LINKS.kols, `${I("external", "s12")}KOL Directory`, "lnk lm")}</span>
      </div>
      <div class="field">${I("search")}<input id="w-q" placeholder="Search wallet or funder" value="${esc(W.q)}" autocomplete="off" spellcheck="false" /></div>
      <div class="ttog" style="gap:12px">${SOURCE_TABS.map((s) => `<button class="lm" title="${s === "all" ? "Every source" : SOURCES[s]}" aria-pressed="${W.source === s}" data-act="wsource" data-k="${s}">${s === "all" ? "All" : `${sourceMark(s, 12)}${SOURCES[s]}`}</button>`).join("")}</div>
      <div class="ttog" style="gap:12px">
        ${TIERS.map(([k, l]) => `<button aria-pressed="${W.tier === k}" data-act="wtier" data-k="${k}">${l}</button>`).join("")}
        <span style="width:1px;height:12px;background:var(--line-s);align-self:center"></span>
        <button aria-pressed="${W.age30}" data-act="wflt" data-k="age30">Age 30d+</button>
        <button aria-pressed="${W.sol05}" data-act="wflt" data-k="sol05">SOL ≥ 0.05</button>
      </div>
    </div>
    ${errEl(W.error)}
    <div class="rows" id="w-rows">
      <div class="row hd" style="${WCOLS}"><span><button class="cb" role="checkbox" aria-checked="${Boolean(all)}" aria-label="Select all" data-act="selAll"></button></span><span>Wallet</span><span>Source</span><span class="num">Age</span><span class="num">SOL</span><span class="num">Txs</span><span class="num">Status</span></div>
      ${table}
    </div>
    ${d && d.total > rows.length ? `<p class="note">Showing the newest ${rows.length} of ${num(d.total)}. Narrow the filters to reach the rest.</p>` : ""}`,
    foot: `
      <div style="display:flex;flex-direction:column;gap:8px;width:100%">
        <div style="display:flex;align-items:center;gap:8px">
          <span style="font-weight:500;white-space:nowrap">${W.sel.size ? `${W.sel.size} selected` : `All ${rows.length} shown`}</span><span class="sp"></span>
          <div class="field sm" style="flex:1;min-width:0"><span class="dim" style="font-size:11px">Tag</span><input id="w-prefix" value="${esc(W.prefix)}" aria-label="Name tag" maxlength="24" /></div>
          <div class="field sm" style="width:56px"><input id="w-emoji" value="${esc(W.emoji)}" placeholder="Emoji" aria-label="Emoji" maxlength="4" /></div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <button class="btn sm" data-act="wcopy" data-k="axiom" ${rows.length ? "" : "disabled"}>${termMark("Axiom", 13)}Copy Axiom JSON</button>
          <button class="btn ghost sm" data-act="wcopy" data-k="padre" ${rows.length ? "" : "disabled"}>${termMark("Terminal", 13)}Copy Terminal JSON</button>
        </div>
      </div>`,
  };
}

/* ============================================================ KOLS */
const KOL_PLAT_META = {
  axiom: { label: "Axiom", file: "axiom.svg" },
  terminal: { label: "Terminal", file: "terminal.svg" },
  fomo: { label: "FOMO", file: "fomo.svg" },
  pump: { label: "Pump", file: "pumpfun.png" },
};
const KOL_PROOF_SHORT = {
  CO_SIGNER_SAME_TX: "Co-Signer",
  BIDIRECTIONAL_CLOSED_LOOP: "2-Way Loop",
  ROUNDTRIP_MAIN_FUNDED_AND_RETURNED: "Roundtrip",
  EXCLUSIVE_MAIN_FUNDED_DEX_TRADER: "Excl Funded",
  MULTI_TX_EXCLUSIVE_FUNDED: "Multi-Tx",
  GENESIS_EXCLUSIVE_REPEAT_TRADER: "Genesis",
  GENESIS_SPL_BAG_TRANSFER: "Genesis + SPL",
  MULTI_BAG_EXCLUSIVE_LOOP: "Multi-Bag",
  ADMIN_VERIFIED_SIDE: "Verified",
  ADMIN_VERIFIED_MAIN: "Main",
};
function kolAvatarSrc(url) {
  if (typeof url !== "string" || !url) return { primary: null, fallback: null };
  const m = /^\/public\/kol-avatars\/([a-z0-9][a-z0-9_-]{0,63}\.(?:webp|png|jpg))$/i.exec(url);
  if (m) {
    const remote = `${api.API_BASE}${url}`;
    if (typeof chrome?.runtime?.getURL === "function") {
      return { primary: chrome.runtime.getURL(`hud/kol-avatars/${m[1]}`), fallback: remote };
    }
    return { primary: remote, fallback: null };
  }
  if (/^https?:\/\//i.test(url)) return { primary: url, fallback: null };
  return url.startsWith("/") ? { primary: `${api.API_BASE}${url}`, fallback: null } : { primary: null, fallback: null };
}
function kolAvatarEl(k) {
  const { primary, fallback } = kolAvatarSrc(k?.avatarUrl);
  const stPrimary = primary ? imgState.get(primary) : null;
  const primarySuppressed = typeof stPrimary === "number" && Date.now() < stPrimary;
  const src = primarySuppressed && fallback ? fallback : primary;
  const nextFallback = src === primary && fallback ? fallback : null;
  const st = src ? imgState.get(src) : null;
  const suppressed = typeof st === "number" && Date.now() < st;
  const loaded = st === "ok";
  const showImg = Boolean(src && !suppressed);
  const mono = String(k?.displayName || k?.handle || "?").trim().slice(0, 1).toUpperCase();
  const fbAttr = nextFallback ? ` data-fallback="${esc(nextFallback)}"` : "";
  return `<span class="k-av${loaded ? " loaded" : ""}" aria-hidden="true"><span>${esc(mono)}</span>${showImg ? `<img src="${esc(src)}"${fbAttr} alt="" width="26" height="26" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ""}</span>`;
}
function fmtUsdSignedCompact(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}
function kolWalletsExport(kol, format) {
  const items = [
    ...(kol.mainWallets ?? []).map((w) => ({ pubkey: w.pubkey, role: "main", hop: 0 })),
    ...(kol.sideWallets ?? []).map((w) => ({ pubkey: w.pubkey, role: "side", hop: w.hop ?? 1 })),
  ];
  if (format === "axiom") {
    return {
      count: items.length,
      json: JSON.stringify(
        items.map((it) => ({
          trackedWalletAddress: it.pubkey,
          name: `${kol.displayName} ${it.role === "side" ? `[SIDE H${it.hop}]` : "[MAIN]"}`,
          emoji: it.role === "side" ? "🕵️" : "👑",
          alertsOnToast: true,
          alertsOnBubble: true,
          groups: ["snitchx-kols", kol.primaryPlatform || "axiom", it.role === "side" ? "kol-side" : "kol-main"],
        })),
        null,
        2,
      ),
    };
  }
  return {
    count: items.length,
    json: JSON.stringify(
      items.map((it) => ({
        address: it.pubkey,
        label: `${kol.displayName} ${it.role === "side" ? `SIDE H${it.hop}` : "MAIN"}`,
        tag: it.role === "side" ? "KOL SIDE" : "KOL",
      })),
      null,
      2,
    ),
  };
}

function kolsScreen() {
  const K = S.kolDir;
  const d = K.data;
  const kpis = d?.kpis;
  const rows = d?.items ?? [];
  const plats = [
    ["all", "All", null],
    ["axiom", "Axiom", "axiom.svg"],
    ["terminal", "Terminal", "terminal.svg"],
    ["fomo", "FOMO", "fomo.svg"],
    ["pump", "Pump", "pumpfun.png"],
  ];
  const tableHtml = !d && K.loading
    ? skelRows(8, [120, 44, 34])
    : rows.length
      ? rows.map((kol) => {
          const open = K.expanded === kol.slug;
          const platMarks = (kol.platforms ?? [])
            .slice(0, 3)
            .map((p) => (KOL_PLAT_META[p] ? bm(KOL_PLAT_META[p].file, 12) : ""))
            .join("");
          const pnlCls = kol.pnl30dUsd == null ? "dim" : kol.pnl30dUsd >= 0 ? "pos" : "neg";
          const mainList = kol.mainWallets ?? [];
          const sideList = kol.sideWallets ?? [];
          const sideCnt = typeof kol.sideWalletCount === "number" ? kol.sideWalletCount : sideList.length;
          const tgUrl = typeof kol.profileUrls?.telegram === "string" && /^https:\/\/t\.me\//.test(kol.profileUrls.telegram)
            ? kol.profileUrls.telegram
            : null;
          const dcUrl = typeof kol.profileUrls?.discord === "string" && /^https:\/\/[^\s]+$/.test(kol.profileUrls.discord)
            ? kol.profileUrls.discord
            : null;
          const webUrl = typeof kol.profileUrls?.website === "string" && /^https:\/\/[^\s]+$/.test(kol.profileUrls.website)
            ? kol.profileUrls.website
            : null;
          const expandedHtml = !open ? "" : `
            <div class="k-exp">
              <div class="k-exp-top">
                <span class="k-exp-links">
                  ${kol.twitterUrl ? ext(kol.twitterUrl, `${bm("x.svg", 10)}@${esc(kol.twitterHandle || kol.handle || "X")}`, "lnk lm") : `<span class="dim">@${esc(kol.handle)}</span>`}
                  ${tgUrl ? ext(tgUrl, `${bm("telegram.svg", 11)}TG`, "lnk lm") : ""}
                  ${dcUrl ? ext(dcUrl, `${bm("discord.svg", 11)}DC`, "lnk lm") : ""}
                  ${webUrl ? ext(webUrl, `${I("globe", "s11")}Site`, "lnk lm") : ""}
                  ${kol.followers ? `<span class="dim">${num(kol.followers)} flw</span>` : ""}
                </span>
                <span class="k-plats">${(kol.platforms ?? []).map((p) => (KOL_PLAT_META[p] ? `<span class="lm dim" style="font-size:10.5px">${bm(KOL_PLAT_META[p].file, 11)}${esc(KOL_PLAT_META[p].label)}</span>` : "")).join("")}</span>
              </div>
              <div class="k-exp-sec">
                <span class="k-exp-sec-hd">${I("wallet", "s11")}Main wallets (${mainList.length})</span>
                ${mainList.length ? mainList.map((w) => `
                  <div class="k-wrow">
                    <span class="k-wrow-l">${I("wallet", "s11")}${addrLink(w.pubkey)}</span>
                    <span class="k-wrow-r">${solMark(10)}${fmtSol(Number(w.solBalanceLamports ?? 0) / 1e9)}${ext(LINKS.wallet(w.pubkey), bm("solscan.svg", 11), "ico sm")}</span>
                  </div>`).join("") : `<span class="dim" style="font-size:11px">No main wallet listed.</span>`}
              </div>
              <div class="k-exp-sec">
                <span class="k-exp-sec-hd side">${I("walletLinked", "s11")}Side wallets (${sideList.length})</span>
                ${sideList.length ? sideList.map((sw) => {
                  const pt = (sw.proofTypes ?? []).map((p) => KOL_PROOF_SHORT[p] ?? p).join(" · ") || "Verified";
                  const sigs = (sw.proofSignatures ?? []).slice(0, 2);
                  return `
                  <div>
                    <div class="k-wrow">
                      <span class="k-wrow-l">${I("walletLinked", "s11")}${addrLink(sw.pubkey)}<span class="k-hop">H${sw.hop ?? 1}</span></span>
                      <span class="k-wrow-r">${solMark(10)}${fmtSol(Number(sw.solBalanceLamports ?? 0) / 1e9)}${ext(LINKS.wallet(sw.pubkey), bm("solscan.svg", 11), "ico sm")}</span>
                    </div>
                    <div class="k-proof-line">
                      <span style="color:var(--hold)">${esc(pt)}</span>
                      ${Number(sw.fundingExclusivityPct) > 0 ? `<span>${Math.round(Number(sw.fundingExclusivityPct))}% excl</span>` : ""}
                      ${sw.dexTradeCount ? `<span>${sw.dexTradeCount} swaps</span>` : ""}
                      ${sigs.map((sigHash, i) => ext(`https://solscan.io/tx/${sigHash}`, `${bm("solscan.svg", 10)}Tx#${i + 1}`, "lnk lm")).join("")}
                    </div>
                  </div>`;
                }).join("") : `<span class="dim" style="font-size:11px">No verified side wallets indexed yet.</span>`}
              </div>
              <div class="k-exp-acts">
                <button class="btn xs" data-act="kcopyOne" data-k="axiom:${esc(kol.slug)}">${termMark("Axiom", 11)}Axiom</button>
                <button class="btn ghost xs" data-act="kcopyOne" data-k="padre:${esc(kol.slug)}">${termMark("Terminal", 11)}Terminal</button>
                <button class="btn ghost xs" data-act="kcopyOne" data-k="raw:${esc(kol.slug)}">${I("copy", "s11")}Copy all</button>
              </div>
            </div>`;
          return `
            <button type="button" class="row k-row${open ? " is-open" : ""}" data-act="kexp" data-k="${esc(kol.slug)}" aria-expanded="${open}">
              <span class="k-who">
                ${kolAvatarEl(kol)}
                <span class="k-meta">
                  <span class="k-name">${esc(kol.displayName)}</span>
                  <span class="k-sub">${kol.twitterHandle ? bm("x.svg", 9) : ""}<span class="k-handle">@${esc(kol.twitterHandle || kol.handle)}</span></span>
                </span>
              </span>
              <span class="k-plats">${platMarks}</span>
              <span class="k-sides${sideCnt > 0 ? "" : " is-zero"}">${sideCnt > 0 ? `${I("walletLinked", "s11")}${sideCnt}` : "—"}</span>
              <span class="k-pnl ${pnlCls}">${fmtUsdSignedCompact(kol.pnl30dUsd)}</span>
            </button>${expandedHtml}`;
        }).join("")
      : `<div class="note" style="padding:16px 0">No KOLs match. Loosen a filter.</div>`;

  return {
    body: `
    <div style="display:flex;flex-direction:column;gap:8px;margin-top:-2px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0">
        <div style="display:flex;flex-direction:column;gap:2px;min-width:0">
          <h3 class="lm" style="margin:0;font:500 15px var(--f-head)">${I("users")}KOL Directory</h3>
          ${kpis ? `<span class="dim" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${num(kpis.totalKols)} KOLs · ${num(kpis.totalMainWallets)} main · ${num(kpis.totalSideWallets)} side</span>` : ""}
        </div>
        <span style="flex:none">${ext(LINKS.kols, `${I("external", "s12")}Full directory`, "lnk lm")}</span>
      </div>
      <div class="field">${I("search")}<input id="k-q" placeholder="Search KOL, @X, Telegram, or wallet" value="${esc(K.q)}" autocomplete="off" spellcheck="false" /></div>
      <div class="ttog" style="gap:10px">
        ${plats.map(([key, lbl, file]) => `<button class="lm" aria-pressed="${K.platform === key}" data-act="kplat" data-k="${key}">${file ? bm(file, 11) : ""}${lbl}</button>`).join("")}
      </div>
      <div class="ttog" style="gap:10px">
        <button class="lm" aria-pressed="${K.hasSides}" data-act="ksides">${I("walletLinked", "s11")}With sides${kpis ? ` ${kpis.kolsWithSideWallets}` : ""}</button>
        <span style="width:1px;height:12px;background:var(--line-s);align-self:center"></span>
        <button aria-pressed="${K.sort === "pnl30d_desc"}" data-act="ksort" data-k="pnl30d_desc">30d PnL</button>
        <button aria-pressed="${K.sort === "side_wallets_desc"}" data-act="ksort" data-k="side_wallets_desc">Sides</button>
        <button aria-pressed="${K.sort === "volume_desc"}" data-act="ksort" data-k="volume_desc">Volume</button>
      </div>
    </div>
    ${errEl(K.error)}
    <div class="rows" id="k-rows">
      <div class="row hd k-hd"><span>KOL</span><span>Plat</span><span class="num">Sides</span><span class="num">30d PnL</span></div>
      ${tableHtml}
    </div>
    ${d && d.total > rows.length ? `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:4px">
        <span class="dim" style="font-size:11px">${K.offset + 1}–${Math.min(d.total, K.offset + rows.length)} of ${num(d.total)}</span>
        <span style="display:inline-flex;gap:6px">
          <button class="btn ghost xs" data-act="kprev" ${K.offset <= 0 || K.loading ? "disabled" : ""}>Prev</button>
          <button class="btn ghost xs" data-act="knext" ${K.offset + rows.length >= d.total || K.loading ? "disabled" : ""}>Next</button>
        </span>
      </div>` : ""}`,
    foot: `
      <div style="display:flex;align-items:center;gap:8px;width:100%">
        <span class="dim" style="font-size:11px;white-space:nowrap">${d ? (d.total ? `${K.offset + 1}–${Math.min(d.total, K.offset + rows.length)} / ${num(d.total)}` : "0 KOLs") : "KOLs"}</span>
        <span class="sp"></span>
        <button class="btn sm" data-act="kcopy" data-k="axiom" ${rows.length && paid() ? "" : "disabled"} title="${paid() ? (K.hasSides ? "Copy verified side wallets for Axiom" : "Copy matching KOL wallets for Axiom") : "Pro or Apex required"}">${termMark("Axiom", 12)}Axiom JSON</button>
        <button class="btn ghost sm" data-act="kcopy" data-k="padre" ${rows.length && paid() ? "" : "disabled"} title="${paid() ? (K.hasSides ? "Copy verified side wallets for Terminal" : "Copy matching KOL wallets for Terminal") : "Pro or Apex required"}">${termMark("Terminal", 12)}Terminal</button>
      </div>`,
  };
}

/* ============================================================ ACCOUNT */
const SETTINGS = [
  ["showOnSites", "Open on Axiom, Terminal, Photon and pump.fun", "shieldCheck"],
  ["inlineLabels", "Label coins and wallets on Axiom and Terminal", "layers"],
  ["autoUnlock", "Auto-unlock insider wallets when I open a coin", "unlock"],
  ["exitAlerts", "Notify me when insiders dump a coin I watch", "bell"],
  ["startPill", "Start minimized as the bar", "minus"],
];

function account() {
  const p = S.profile;
  const A = S.account;
  if (!p) return { body: `<div class="a-stage"><span class="skel" style="width:50%"></span><span class="skel" style="width:100%;height:3px"></span><span class="skel" style="width:100%;height:3px"></span></div>${errEl(A.error)}` };
  const q = p.quota ?? { unlockedMintsToday: 0, dailyMintUnlockLimit: 0, coldScansToday: 0, dailyColdScanLimit: 0 };
  const activeDevices = Array.isArray(p.devices) ? p.devices.filter((d) => d && d.active) : [];
  const used = activeDevices.length;
  const maxDevices = typeof p.maxDevices === "number" ? p.maxDevices : 0;
  const ref = p.referrals;
  const refUrl = ref?.sharePath ? `${SITE_URL}${ref.sharePath}` : null;
  const allowance = paid() ? `
      <div style="display:flex;flex-direction:column;gap:6px"><div style="display:flex;justify-content:space-between"><span>Unlocks</span><span><b style="font-weight:500">${q.unlockedMintsToday}</b><span class="dim"> / ${q.dailyMintUnlockLimit}</span></span></div>${meter(q.unlockedMintsToday, q.dailyMintUnlockLimit)}</div>
      <div style="display:flex;flex-direction:column;gap:6px"><div style="display:flex;justify-content:space-between"><span>Cold scans</span><span><b style="font-weight:500">${q.coldScansToday}</b><span class="dim"> / ${q.dailyColdScanLimit}</span></span></div>${meter(q.coldScansToday, q.dailyColdScanLimit)}</div>`
    : `<span class="ink2">The free plan checks who launched any coin. Unlocking insider wallets, live exits and cold scans need a paid plan or trial.</span>`;
  return { body: `
    <div style="display:flex;align-items:center;gap:8px;min-width:0">
      <span class="chip plan" style="height:20px;font-size:11px">${esc(plan().toUpperCase())}${p.onTrial ? " TRIAL" : ""}</span><span class="ink2" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.email ?? "")}</span><span class="sp"></span>
      ${plan() !== "apex" ? ext(LINKS.pricing, `${I("sparkle", "s12")}Upgrade`, "lnk lm") : ""}
    </div>
    ${p.planExpiresAtMs && paid() ? `<p class="note" style="margin-top:-8px">${esc(planLabel())}${p.onTrial ? " trial" : ""} until ${new Date(p.planExpiresAtMs).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</p>` : ""}
    <div class="a-stage">
      <span class="lbl lm">${I("clock", "s12")}Today's allowance · resets in <span data-until="${Date.now() + msToUtcMidnight()}" data-fmt="{c}">${countdown(msToUtcMidnight())}</span></span>
      ${allowance}
    </div>
    <div><div class="a-sec"><h3>${I("settings", "s12")}On trading sites</h3></div>
      <div class="rows" style="margin-top:4px">${SETTINGS.map(([k, l, ic]) => `<div class="row" style="grid-template-columns:1fr auto;min-height:34px"><span class="ink2 lm" style="white-space:normal">${I(ic, "s12")}${l}</span>${sw(k, l, S.settings[k])}</div>`).join("")}</div></div>
    <div><div class="a-sec"><h3>${I("browser", "s12")}Browsers</h3><span class="dim">${used} of ${maxDevices} slots</span></div>
      <div class="rows" style="margin-top:4px">${activeDevices.map((d) => `
        <div class="row" style="grid-template-columns:16px minmax(0,1fr) auto;min-height:38px">
          <span class="dim">${I("browser", "s12")}</span>
          <span style="display:flex;flex-direction:column;min-width:0"><span style="overflow:hidden;text-overflow:ellipsis">${esc(d.deviceLabel)}</span><span class="dim" style="font-size:11px">${d.current ? "this browser · active now" : `last seen ${ageShort(d.rotatedAtMs)} ago`}</span></span>
          ${d.current ? `<span class="dim" style="font-size:11px">This one</span>`
            : A.confirm === d.sessionId ? `<span class="confirm"><button class="lnk dng" data-act="removeYes" data-k="${esc(d.sessionId)}" ${A.removing ? "disabled" : ""}>${A.removing ? "Removing…" : "Remove"}</button><button class="lnk" style="color:var(--ink-3)" data-act="removeNo">Keep</button></span>`
            : `<button class="lnk" style="font-size:11.5px" data-act="remove" data-k="${esc(d.sessionId)}">Remove</button>`}
        </div>`).join("")}</div>
      ${errEl(A.error)}
      <p class="note" style="margin-top:6px;font-size:11px">${p.swapCooldownUntilMs && p.swapCooldownUntilMs > Date.now() ? `A removed slot frees up in <span data-until="${p.swapCooldownUntilMs}" data-fmt="{c}">${countdown(p.swapCooldownUntilMs - Date.now())}</span>.` : "A removed browser's slot frees up 24 hours later."}</p></div>
    <div><div class="a-sec"><h3>${I("gift", "s12")}Referral link</h3><span class="sp"></span>${ref ? `<span class="dim" style="font-size:11px">${ref.totalSignups} joined · ${ref.paidConversions} paid · +${ref.totalPermanentUnlocksEarned} unlocks a day</span>` : ""}</div>
      ${refUrl
        ? `<div class="field" style="margin-top:4px">${I("link")}<span class="mono" style="color:var(--ink);font-size:12px;flex:1;overflow:hidden;text-overflow:ellipsis">${esc(refUrl.replace(/^https?:\/\//, ""))}</span>${copyBtn(refUrl, "Copy link")}</div>`
        : `<p class="note" style="margin-top:6px">${ext(LINKS.referrals, "Pick your snitchx.io/@ link")} and earn days and unlocks when friends join.</p>`}</div>`,
    foot: `${ext(LINKS.kols, `${I("external", "s12")}KOL Directory`, "lnk lm")}<span class="sep">·</span>${ext(LINKS.account, `${I("external", "s12")}Account`, "lnk lm")}<span class="sp"></span><button class="btn ghost sm" data-act="signOut">${I("logout", "s12")}Sign out</button>` };
}

/* ------------------------------------------------------------ render */
function view() {
  if (!S.booted) return { body: `<div class="a-stage" style="margin-top:8px"><span class="skel" style="width:40%"></span><span class="skel" style="width:70%;height:22px"></span></div>` };
  if (!S.signed) return entry();
  if (S.screen === "live") return liveScreen();
  if (S.screen === "wallets") return wallets();
  if (S.screen === "kols") return kolsScreen();
  if (S.screen === "account") return account();
  return scan();
}

function applyWalletFlashAndBarAnim(itemEl, pubkey, targetFillPct, afterRebuild = false) {
  const fillEl = itemEl.querySelector(".w-bag-fill");
  const flash = scanLiveUi.flashByWallet.get(pubkey);
  const now = Date.now();
  if (!flash || now >= flash.untilMs) {
    if (fillEl) fillEl.style.width = `${targetFillPct}%`;
    return;
  }
  const appliedSeq = Number(itemEl.dataset.flashSeq || "0");
  if (!afterRebuild && appliedSeq === flash.seq) {
    if (fillEl) fillEl.style.width = `${targetFillPct}%`;
    return;
  }
  itemEl.dataset.flashSeq = String(flash.seq);
  itemEl.classList.remove("is-flash-sell", "is-flash-buy");
  void itemEl.offsetWidth;
  itemEl.classList.add(flash.dir === "buy" ? "is-flash-buy" : "is-flash-sell");
  const prevTimer = scanLiveUi.flashTimers.get(pubkey);
  if (prevTimer) clearTimeout(prevTimer);
  scanLiveUi.flashTimers.set(pubkey, setTimeout(() => {
    scanLiveUi.flashTimers.delete(pubkey);
    itemEl.classList.remove("is-flash-sell", "is-flash-buy");
  }, Math.max(120, flash.untilMs - now)));

  if (fillEl) {
    const startPct = flash.fromFillPct;
    if ((flash.dir === "buy" || afterRebuild) && startPct !== targetFillPct) {
      fillEl.style.transition = "none";
      fillEl.style.width = `${startPct}%`;
      void fillEl.offsetWidth;
      fillEl.style.transition = "";
      fillEl.style.width = `${targetFillPct}%`;
    } else {
      fillEl.style.width = `${targetFillPct}%`;
    }
  }
}

function replayActiveWalletFlashes(model) {
  if (!model || !scanLiveUi.flashByWallet.size) return;
  const byPk = new Map();
  for (const el of hud.querySelectorAll(".w-item[data-wallet]")) {
    byPk.set(el.dataset.wallet, el);
  }
  for (const folder of model.folders) {
    if (folder.closed) continue;
    for (const r of folder.rows) {
      const el = byPk.get(r.pubkey);
      if (el) applyWalletFlashAndBarAnim(el, r.pubkey, r.bagFillPct, true);
    }
  }
}

function tryPatchScanDomInPlace(model) {
  if (!model || !S.scan.full || S.scan.full.mint !== model.mint) return false;
  if (model.domSig !== scanLiveUi.domSig) return false;
  const stageEl = hud.querySelector(`[data-scan-stage="${model.mint}"]`);
  const rosterRoot = hud.querySelector(`[data-scan-roster="${model.mint}"]`);
  if (!stageEl || !rosterRoot) return false;

  const v = S.scan.full;
  const L = LAUNCHERS[v.launcher] ?? LAUNCHERS.UNKNOWN_BUNDLER;
  const heldPctOfBought = model.boughtBps > 0 ? Math.round((model.remBps / model.boughtBps) * 100) : 0;
  const soldPctOfBought = model.boughtBps > 0 ? Math.max(0, 100 - heldPctOfBought) : 0;
  const allSold = L.bundled && model.boughtBps > 0 && model.remBps === 0;
  const stillHolding = model.remBps > 0;
  const hasMetricsEl = Boolean(stageEl.querySelector(".s-metrics"));
  if ((model.boughtBps > 0) !== hasMetricsEl) return false;

  const byPk = new Map();
  for (const el of rosterRoot.querySelectorAll(".w-item[data-wallet]")) {
    byPk.set(el.dataset.wallet, el);
  }
  for (const folder of model.folders) {
    if (!rosterRoot.querySelector(`[data-folder="${folder.g}"]`)) return false;
    if (folder.closed) continue;
    for (const r of folder.rows) {
      const el = byPk.get(r.pubkey);
      if (!el || el.dataset.compact !== (r.compact ? "1" : "0")) return false;
    }
  }

  const headLive = hud.querySelector(".a-head .a-live");
  if (headLive) {
    const nextLive = liveWord();
    if (nextLive && headLive.outerHTML !== nextLive) headLive.outerHTML = nextLive;
  }

  const statusEl = stageEl.querySelector("[data-scan-status]");
  if (statusEl) {
    const nextStatus = !L.bundled
      ? `<span class="s-status" data-scan-status><i class="s-dot"></i>Organic</span>`
      : allSold
        ? `<span class="s-status is-sold" data-scan-status><i class="s-dot"></i>Exited</span>`
        : `<span class="s-status is-hold" data-scan-status><i class="s-dot"></i>${model.holdingCount} holding · ${model.soldCount} out</span>`;
    if (statusEl.outerHTML !== nextStatus) statusEl.outerHTML = nextStatus;
  }

  if (model.boughtBps > 0) {
    const heldVal = stageEl.querySelector("[data-live-held]");
    const heldSol = stageEl.querySelector("[data-live-held-sol]");
    const boughtVal = stageEl.querySelector("[data-live-bought]");
    const boughtSol = stageEl.querySelector("[data-live-bought-sol]");
    const soldVal = stageEl.querySelector("[data-live-sold]");
    const soldSol = stageEl.querySelector("[data-live-sold-sol]");
    const barHold = stageEl.querySelector(".s-bar-hold");
    const barSold = stageEl.querySelector(".s-bar-sold");
    if (heldVal) {
      heldVal.textContent = `${pctOf(model.remBps)}%`;
      heldVal.className = `s-m-val ${allSold ? "is-sold" : stillHolding ? "is-hold" : ""}`;
    }
    if (heldSol) {
      const nextHeldSol = allSold ? "Exited" : `${solMark(11)}${fmtSol(model.totalHoldSol)} SOL`;
      if (heldSol.innerHTML !== nextHeldSol) heldSol.innerHTML = nextHeldSol;
      heldSol.className = `s-m-sol ${allSold ? "is-sold" : ""}`;
    }
    if (boughtVal) boughtVal.textContent = `${pctOf(model.boughtBps)}%`;
    if (boughtSol) {
      const nextBSol = `${solMark(11)}${fmtSol(model.totalBoughtSol)} SOL`;
      if (boughtSol.innerHTML !== nextBSol) boughtSol.innerHTML = nextBSol;
    }
    if (soldVal) {
      soldVal.textContent = `${pctOf(model.soldBps)}%`;
      soldVal.className = `s-m-val ${model.soldBps > 0 ? "is-sold" : ""}`;
    }
    if (soldSol) {
      const nextSSol = model.obsSoldCount > 0 && model.obsSoldSolSum > 0
        ? `${solMark(11)}${fmtSol(model.obsSoldSolSum)}${model.obsSoldCount < model.soldCount ? "+" : ""} SOL`
        : `${model.soldCount} of ${model.buyerCount || model.allCount} out`;
      if (soldSol.innerHTML !== nextSSol) soldSol.innerHTML = nextSSol;
    }
    if (barHold) barHold.style.width = `${heldPctOfBought}%`;
    if (barSold) barSold.style.width = `${soldPctOfBought}%`;
  }

  const flagsEl = stageEl.querySelector("[data-scan-flags]");
  if (flagsEl) {
    const mergedFlags = model.hasLiveTapeChurn && !(v.flags ?? []).includes("WASH_VOLUME")
      ? [...(v.flags ?? []), "WASH_VOLUME"]
      : (v.flags ?? []);
    const flags = mergedFlags.filter((f) => !LAUNCH_PLATFORM_FLAGS[f] && FLAGS[f]);
    flagsEl.style.display = flags.length ? "" : "none";
    const nextFlagsHtml = flags.map((f) => `<span class="chip ${FLAGS[f].tone === "danger" ? "dng" : FLAGS[f].tone === "warn" ? "warn" : ""}">${I("flag", "s12")}${FLAGS[f].label}</span>`).join("");
    if (flagsEl.innerHTML !== nextFlagsHtml) flagsEl.innerHTML = nextFlagsHtml;
  }

  const totalEl = rosterRoot.querySelector("[data-roster-total]");
  if (totalEl) totalEl.textContent = String(model.allCount);
  const bAll = rosterRoot.querySelector('[data-act="wFilter"][data-k="all"]');
  const bHold = rosterRoot.querySelector('[data-act="wFilter"][data-k="holding"]');
  const bSold = rosterRoot.querySelector('[data-act="wFilter"][data-k="sold"]');
  if (bAll) bAll.textContent = `All ${model.allCount}`;
  if (bHold) {
    const hHtml = `<span class="f-dot is-hold"></span>Holding ${model.holdingCount}`;
    if (bHold.innerHTML !== hHtml) bHold.innerHTML = hHtml;
  }
  if (bSold) {
    const sHtml = `<span class="f-dot is-sold"></span>Sold ${model.soldCount}`;
    if (bSold.innerHTML !== sHtml) bSold.innerHTML = sHtml;
  }

  for (const folder of model.folders) {
    const secEl = rosterRoot.querySelector(`[data-folder="${folder.g}"]`);
    if (secEl) {
      const cntEl = secEl.querySelector(".f-hd-n");
      const sumEl = secEl.querySelector(".f-hd-sum");
      if (cntEl && cntEl.textContent !== folder.countMeta) cntEl.textContent = folder.countMeta;
      if (sumEl && sumEl.innerHTML !== folder.sumHtml) sumEl.innerHTML = folder.sumHtml;
    }
    if (folder.closed) continue;
    for (const r of folder.rows) {
      const itemEl = byPk.get(r.pubkey);
      if (!itemEl) continue;
      const badgesEl = itemEl.querySelector("[data-w-badges]");
      if (badgesEl && badgesEl.innerHTML !== r.badgesHtml) badgesEl.innerHTML = r.badgesHtml;
      const pctEl = itemEl.querySelector(".w-pct-line");
      if (pctEl && pctEl.innerHTML !== r.pctHtml) pctEl.innerHTML = r.pctHtml;
      if (!r.compact) {
        const bagRow = itemEl.querySelector(".w-bag-row");
        if (bagRow && bagRow.getAttribute("title") !== r.barTitle) bagRow.setAttribute("title", r.barTitle);
        const bagBar = itemEl.querySelector(".w-bag-bar");
        if (bagBar && bagBar.getAttribute("aria-label") !== r.barTitle) bagBar.setAttribute("aria-label", r.barTitle);
        const ghostEl = itemEl.querySelector(".w-bag-ghost");
        if (ghostEl) ghostEl.style.opacity = r.showGhost ? "1" : "0";
        const bagPct = itemEl.querySelector(".w-bag-pct");
        if (bagPct) {
          bagPct.textContent = `${r.keptRatioPct}%`;
          bagPct.className = `w-bag-pct ${r.stCls}`;
        }
        const tradesEl = itemEl.querySelector(".w-trades");
        if (tradesEl && tradesEl.innerHTML !== r.tradesHtml) tradesEl.innerHTML = r.tradesHtml;
      }
      applyWalletFlashAndBarAnim(itemEl, r.pubkey, r.bagFillPct, false);
    }
  }
  return true;
}

function render() {
  if (dragging) { renderQueued = true; return; }
  renderQueued = false;
  const canUseScanModel = Boolean(
    S.booted
    && S.signed
    && S.mode === "open"
    && S.screen === "scan"
    && S.scan.full
    && S.scan.full.mint === S.scan.mint
    && !S.scan.loading
    && !S.scan.unlocking
    && !S.scan.error,
  );
  const model = canUseScanModel ? buildScanLiveModel(S.scan.full) : null;
  if (model && !S.toast && tryPatchScanDomInPlace(model)) {
    return;
  }
  for (const el of hud.querySelectorAll("[data-scroll]")) scrollMemo.set(el.dataset.scroll, el.scrollTop);
  const a = document.activeElement;
  const focus = a && a.id ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : a?.dataset?.otp ? { otp: a.dataset.otp } : null;
  activeScanModel = model;
  try {
    hud.innerHTML = shell(view());
  } finally {
    activeScanModel = null;
  }
  scanLiveUi.domSig = model ? model.domSig : "";
  hud.classList.toggle("is-pill", S.mode === "pill");
  for (const el of hud.querySelectorAll(".c-av > img, .k-av > img")) {
    if (el.complete && el.naturalWidth > 0) {
      mapSetBounded(imgState, el.getAttribute("src"), "ok");
      el.parentElement?.classList.add("loaded");
    }
  }
  for (const el of hud.querySelectorAll("[data-scroll]")) el.scrollTop = scrollMemo.get(el.dataset.scroll) ?? 0;
  if (model) replayActiveWalletFlashes(model);
  if (focus) {
    const el = focus.id ? document.getElementById(focus.id) : hud.querySelector(`[data-otp="${focus.otp}"]`);
    if (el) { el.focus(); if (focus.s != null) try { el.setSelectionRange(focus.s, focus.e); } catch { /* not a text field */ } }
  }
}

let toastTimer = 0;
function toast(t) {
  S.toast = t;
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { S.toast = ""; render(); }, 1800);
}

async function copy(text, msg) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
  }
  toast(ok ? msg : "Couldn't copy. Try again.");
}

/* ------------------------------------------------------------ size and drag */
function setMode(mode) {
  S.mode = mode;
  toParent({ sx: "mode", mode });
  syncFeed();
  render();
}

hud.addEventListener("pointerdown", (e) => {
  const resizeHandle = e.target.closest("[data-resize]");
  if (resizeHandle && e.button === 0 && S.mode === "open") {
    e.preventDefault();
    const sy0 = e.screenY;
    let moved = false;
    let raf = 0;
    let latestDy = 0;
    dragging = true;
    resizeHandle.classList.add("is-active");
    resizeHandle.setPointerCapture(e.pointerId);
    const flushResize = () => {
      raf = 0;
      toParent({ sx: "resizemove", dh: latestDy });
    };
    const move = (ev) => {
      const dy = ev.screenY - sy0;
      if (!moved && Math.abs(dy) < 2) return;
      if (!moved) {
        moved = true;
        toParent({ sx: "resizestart" });
      }
      latestDy = dy;
      if (!raf) raf = window.requestAnimationFrame(flushResize);
    };
    const up = (ev) => {
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      if (moved && ev.type === "pointerup") {
        latestDy = ev.screenY - sy0;
        toParent({ sx: "resizemove", dh: latestDy });
      }
      resizeHandle.classList.remove("is-active");
      resizeHandle.removeEventListener("pointermove", move);
      resizeHandle.removeEventListener("pointerup", up);
      resizeHandle.removeEventListener("pointercancel", up);
      dragging = false;
      if (moved) toParent({ sx: "resizeend" });
      if (renderQueued) render();
    };
    resizeHandle.addEventListener("pointermove", move);
    resizeHandle.addEventListener("pointerup", up);
    resizeHandle.addEventListener("pointercancel", up);
    return;
  }
  const handle = e.target.closest("[data-drag]");
  if (!handle || e.button !== 0 || e.target.closest("button, a, input")) return;
  e.preventDefault();
  // Use OS screen coordinates (screenX/screenY) so moving the iframe never shifts
  // the pointer coordinate origin and creates zero feedback-loop jitter.
  const sx0 = e.screenX;
  const sy0 = e.screenY;
  let moved = false;
  let raf = 0;
  let latestDx = 0;
  let latestDy = 0;
  dragging = true;
  handle.setPointerCapture(e.pointerId);
  const flushDrag = () => {
    raf = 0;
    toParent({ sx: "dragmove", dx: latestDx, dy: latestDy });
  };
  const move = (ev) => {
    const dx = ev.screenX - sx0;
    const dy = ev.screenY - sy0;
    if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    if (!moved) {
      moved = true;
      toParent({ sx: "dragstart" });
    }
    latestDx = dx;
    latestDy = dy;
    if (!raf) raf = window.requestAnimationFrame(flushDrag);
  };
  const up = (ev) => {
    if (raf) {
      window.cancelAnimationFrame(raf);
      raf = 0;
    }
    if (moved && ev.type === "pointerup") {
      latestDx = ev.screenX - sx0;
      latestDy = ev.screenY - sy0;
      toParent({ sx: "dragmove", dx: latestDx, dy: latestDy });
    }
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", up);
    handle.removeEventListener("pointercancel", up);
    dragging = false;
    if (moved) toParent({ sx: "dragend" });
    if (renderQueued) render();
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up);
  handle.addEventListener("pointercancel", up);
});
hud.addEventListener("dblclick", (e) => {
  if (e.target.closest("[data-resize]") && S.mode === "open") {
    toParent({ sx: "resizereset" });
    return;
  }
  if (S.mode === "pill" && e.target.closest(".c-bar") && !e.target.closest("button")) setMode("open");
});

/* ------------------------------------------------------------ inline labeling bridge */
let shelfSyncTimer = 0;

function pushInlineState() {
  toParent({
    sx: "inlineState",
    state: {
      enabled: S.settings.inlineLabels !== false,
      signed: S.signed,
      paid: paid(),
      mint: S.scan.mint,
      light: S.scan.light,
      full: S.scan.full,
      solUsdPrice: currentSolUsd(),
    },
  });
}

async function hydrateInlineShelf() {
  if (!S.signed || !paid() || S.settings.inlineLabels === false) return;
  const cached = api.getSharedShelf?.();
  if (Array.isArray(cached) && cached.length) {
    rememberShelfItems(cached);
    toParent({ sx: "inlineShelfWallets", items: cached });
    return;
  }
  try {
    const res = await api.walletsCatalog({ scope: "all", sort: "unmasked_desc", limit: 200 });
    if (Array.isArray(res?.items) && res.items.length) {
      rememberShelfItems(res.items);
      api.saveSharedShelf?.(res.items, { fullCatalog: true });
      toParent({ sx: "inlineShelfWallets", items: res.items });
    }
  } catch (err) {
    void err;
  }
}

async function hydrateInlineKols() {
  if (!S.signed) return;
  const cached = api.getSharedKols?.();
  if (Array.isArray(cached) && cached.length) {
    const changed = rememberKolItems(cached, { replace: true });
    if (S.settings.inlineLabels !== false) {
      toParent({ sx: "inlineKolWallets", items: cached, apiBase: api.API_BASE, replace: true });
    }
    if (changed && S.screen === "scan" && S.scan.full) render();
    return;
  }
  try {
    const res = await api.kolWalletMap();
    if (Array.isArray(res?.items) && res.items.length) {
      const changed = rememberKolItems(res.items, { replace: true });
      api.saveSharedKols?.(res.items, { version: res.version || "", fullMap: true });
      if (S.settings.inlineLabels !== false) {
        toParent({ sx: "inlineKolWallets", items: res.items, apiBase: api.API_BASE, replace: true });
      }
      if (changed && S.screen === "scan" && S.scan.full) render();
    }
  } catch (err) {
    void err;
  }
}

function stopInlineShelfSync() {
  clearInterval(shelfSyncTimer);
  shelfSyncTimer = 0;
}

function startInlineShelfSync() {
  stopInlineShelfSync();
  if (!S.signed) return;
  void hydrateInlineKols();
  if (S.settings.inlineLabels !== false && canExport()) void hydrateInlineShelf();
  shelfSyncTimer = setInterval(() => {
    if (!document.hidden) {
      void hydrateInlineKols();
      if (S.settings.inlineLabels !== false && canExport()) void hydrateInlineShelf();
    }
  }, 120_000);
}

async function handleInlineLightBatch(rawMints) {
  if (S.settings.inlineLabels === false) return;
  const mints = (Array.isArray(rawMints) ? rawMints : [])
    .filter((c) => typeof c === "string" && B58.test(c))
    .slice(0, 50);
  if (!mints.length) return;
  try {
    const res = await api.scanLight(mints);
    if (typeof res?.solUsdPrice === "number" && res.solUsdPrice > 0) S.market.solUsdPrice = res.solUsdPrice;
    if (Array.isArray(res?.items)) {
      toParent({ sx: "inlineLightResult", items: res.items, solUsdPrice: res.solUsdPrice });
    }
  } catch (err) {
    void err;
  }
}

async function handleInlineInspectMint(rawMint, action) {
  const mint = typeof rawMint === "string" && B58.test(rawMint) ? rawMint : null;
  if (!mint) return;
  S.screen = "scan";
  syncFeed();
  if (S.scan.mint !== mint) {
    const src = S.page.candidates.includes(mint) ? "page" : "paste";
    // Reached only from a trusted click on an inline chip (inline.js isolateClick).
    await openMint(mint, src, null, [], null, true);
  }
  if (action === "unlock" && S.signed && paid() && !S.scan.full && !S.scan.unlocking && S.scan.mint === mint) {
    await loadFull();
  }
  render();
}

async function handleInlineLookupWallet(rawPubkey) {
  const pubkey = typeof rawPubkey === "string" && B58.test(rawPubkey) ? rawPubkey : null;
  if (!pubkey || !S.signed || !paid() || S.settings.inlineLabels === false) return;
  try {
    const res = await api.lookupWallets([pubkey]);
    if (Array.isArray(res?.items) && res.items.length) {
      rememberShelfItems(res.items);
      api.saveSharedShelf?.(res.items);
      toParent({ sx: "inlineShelfWallets", items: res.items });
    }
    if (Array.isArray(res?.kolItems) && res.kolItems.length) {
      rememberKolItems(res.kolItems);
      api.saveSharedKols?.(res.kolItems);
      toParent({ sx: "inlineKolWallets", items: res.kolItems, apiBase: api.API_BASE });
    }
  } catch (err) {
    void err;
  }
}

async function handleInlineLookupWalletsBatch(rawPubkeys) {
  if (!S.signed || !paid() || S.settings.inlineLabels === false) return;
  const pubkeys = (Array.isArray(rawPubkeys) ? rawPubkeys : [])
    .filter((c) => typeof c === "string" && B58.test(c))
    .slice(0, 100);
  if (!pubkeys.length) return;
  try {
    const res = await api.lookupWallets(pubkeys);
    if (Array.isArray(res?.items) && res.items.length) {
      rememberShelfItems(res.items);
      api.saveSharedShelf?.(res.items);
      toParent({ sx: "inlineShelfWallets", items: res.items });
    }
    if (Array.isArray(res?.kolItems) && res.kolItems.length) {
      rememberKolItems(res.kolItems);
      api.saveSharedKols?.(res.kolItems);
      toParent({ sx: "inlineKolWallets", items: res.kolItems, apiBase: api.API_BASE });
    }
  } catch (err) {
    void err;
  }
}

/* ------------------------------------------------------------ the page's coin (via background broker) */
function handleBrokerMessage(m) {
  if (!m || typeof m !== "object") return;
  if (m.sx === "pingReady") {
    if (S.booted) toParent({ sx: "ready" });
    return;
  }
  if (m.sx === "pos" && Number.isFinite(m.x) && Number.isFinite(m.y)) {
    framePos.x = m.x;
    framePos.y = m.y;
  } else if (m.sx === "mode" && (m.mode === "open" || m.mode === "pill")) {
    S.mode = m.mode;
    syncFeed();
    render();
  } else if (m.sx === "page") {
    const candidates = (Array.isArray(m.candidates) ? m.candidates : []).filter((c) => typeof c === "string" && B58.test(c)).slice(0, 16);
    const explicitMint = typeof m.explicitMint === "string" && B58.test(m.explicitMint) ? m.explicitMint : null;
    const host = typeof m.host === "string" ? m.host.replace(/^www\./, "") : "";
    const url = typeof m.url === "string" ? m.url : "";
    const symbol = typeof m.symbol === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/.test(m.symbol) ? m.symbol : null;
    const changed = url !== S.page.url || explicitMint !== S.page.explicitMint || candidates.join() !== S.page.candidates.join();
    const activation = { active: m.userActivated === true, id: Number.isSafeInteger(m.activationId) ? m.activationId : 0 };
    S.page = { host, url, candidates, explicitMint, symbol, activation };
    syncFeed();
    if (!changed) render();
    if (changed) resolvePageMint();
  } else if (m.sx === "inlineLightBatch") {
    void handleInlineLightBatch(m.mints);
  } else if (m.sx === "pageActivation") {
    handlePageActivation(m.activationId);
  } else if (m.sx === "inlineInspectMint") {
    void handleInlineInspectMint(m.mint, m.action);
  } else if (m.sx === "inlineLookupWallet") {
    void handleInlineLookupWallet(m.pubkey);
  } else if (m.sx === "inlineLookupWalletsBatch") {
    void handleInlineLookupWalletsBatch(m.pubkeys);
  } else if (m.sx === "inlineLiveMarket" && m.market && typeof m.market === "object") {
    const mk = m.market;
    if (mk.mint && mk.mint === S.scan.mint) {
      const prevHolders = S.market.mint === mk.mint ? S.market.holders : Object.create(null);
      const nextHolders = Object.assign(Object.create(null), prevHolders);
      if (mk.holders && typeof mk.holders === "object") {
        for (const [k, v] of Object.entries(mk.holders)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype" || !v || typeof v !== "object") continue;
          const rem = typeof v.remainingBps === "number" && Number.isFinite(v.remainingBps) && v.remainingBps >= 0 && v.remainingBps <= 10_000
            ? Math.round(v.remainingBps)
            : undefined;
          nextHolders[k] = rem !== undefined ? { ...v, remainingBps: rem } : { ...v, remainingBps: undefined };
        }
      }
      const mcUsd = typeof mk.marketCapUsd === "number" && Number.isFinite(mk.marketCapUsd) && mk.marketCapUsd >= 0 ? mk.marketCapUsd : null;
      const mcSol = typeof mk.marketCapSol === "number" && Number.isFinite(mk.marketCapSol) && mk.marketCapSol >= 0 ? mk.marketCapSol : null;
      S.market = {
        ...S.market,
        mint: mk.mint,
        marketCapUsd: mcUsd ?? S.market.marketCapUsd,
        marketCapSol: mcSol ?? S.market.marketCapSol,
        holders: nextHolders,
      };
      // While our exit watch runs, the wallet list keeps the balances we read from chain; the page's
      // figures are only folded in once the watch is over and our numbers have stopped updating.
      if (S.scan.full?.mint === mk.mint && Array.isArray(S.scan.full.wallets) && !chainBalancesLive(S.scan.full, mk.mint)) {
        let touched = false;
        const nextWallets = S.scan.full.wallets.map((w) => {
          const h = Object.hasOwn(S.market.holders, w.pubkey) ? S.market.holders[w.pubkey] : null;
          if (h && typeof h.remainingBps === "number" && h.remainingBps !== w.remainingBps) {
            touched = true;
            return { ...w, remainingBps: h.remainingBps, boughtBps: Math.max(w.boughtBps ?? 0, h.remainingBps) };
          }
          return w;
        });
        if (touched) {
          const totals = computeClusterSupplyTotals(
            nextWallets,
            S.scan.full.insiderBoughtBps,
            S.scan.full.insiderRemainingBps,
            mk.mint,
          );
          S.scan.full = {
            ...S.scan.full,
            wallets: nextWallets,
            insiderBoughtBps: totals.boughtBps,
            insiderRemainingBps: totals.remBps,
          };
        }
      }
      if (S.screen === "scan" || S.mode === "pill") render();
    }
  }
}
connectHudPort();

/* Automatic unlocks require a real user activation; see auto-unlock.js. Manual Unlock is unaffected. */
const autoUnlockGate = createAutoUnlockGate();
// Preserves an unspent click/activation grant across delayed SPA DOM hydration on the same URL.
let pendingUrlGrant = null;
let hudSelfActivatedUrl = "";

function hasPendingUrlGrant(url) {
  if (!pendingUrlGrant || !url || pendingUrlGrant.url !== url) return false;
  if (pendingUrlGrant.hudTrusted === true) return true;
  return autoUnlockGate.isUnspentActivation(pendingUrlGrant.id);
}

function mayAutoSpend(mint) {
  const ok = autoUnlockGate.mayAutoSpend(S.scan, mint, Boolean(mint) && api.isUnlockedToday(mint));
  if (ok) pendingUrlGrant = null;
  return ok;
}

/** First real activation in a page that loaded on a coin: auto-unlock that one coin (once per page). */
function handlePageActivation(rawId) {
  if (!autoUnlockGate.grantForFirstActivation(rawId)) return;
  if (S.page.url) pendingUrlGrant = { url: S.page.url, id: rawId, hudTrusted: false };
  if (S.scan.source === "page" && S.scan.mint && !S.scan.full) S.scan.autoGrant = true;
  if (S.scan.source !== "page" || !S.scan.mint || S.scan.full || S.scan.unlocking) return;
  const v = S.scan.light;
  const knownLaunch = Boolean(v && v.known !== false && v.notLaunchpadToken !== true && v.coverage !== "cold_requires_pro");
  if (knownLaunch && paid() && S.settings.autoUnlock !== false && unlocksLeft() !== 0 && mayAutoSpend(S.scan.mint)) loadFull();
}

/** First trusted pointer/key gesture directly inside the HUD iframe for the currently open page coin. */
function handleHudTrustedGesture(e) {
  if (e.isTrusted !== true) return;
  if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
  if (e.target?.closest?.('[data-act="close"], [data-act="unlock"], [data-act="minimize"]')) return;
  if (!S.page.url || hudSelfActivatedUrl === S.page.url) return;
  if (S.scan.source !== "page" && !S.page.candidates.length) return;
  if (S.scan.full || S.scan.unlocking) return;
  hudSelfActivatedUrl = S.page.url;
  pendingUrlGrant = { url: S.page.url, id: 0, hudTrusted: true };
  if (S.scan.source === "page" && S.scan.mint) {
    S.scan.autoGrant = true;
    const v = S.scan.light;
    const knownLaunch = Boolean(v && v.known !== false && v.notLaunchpadToken !== true && v.coverage !== "cold_requires_pro");
    if (knownLaunch && paid() && S.settings.autoUnlock !== false && unlocksLeft() !== 0 && mayAutoSpend(S.scan.mint)) loadFull();
  }
}

let pageSeq = 0;
async function resolvePageMint() {
  const seq = ++pageSeq;
  const cands = S.page.candidates;
  if (!cands.length) {
    if (pendingUrlGrant && pendingUrlGrant.url !== S.page.url) pendingUrlGrant = null;
    if (S.scan.source === "page") {
      resetScanLiveUi(null);
      S.scan = { ...S.scan, mint: null, light: null, full: null, error: "", pick: [], autoGrant: false };
      live?.setWatchedLight?.(null);
      pushInlineState();
      render();
    }
    return;
  }
  // A pasted coin stays until the page moves to another coin.
  if (S.scan.source === "paste" && S.scan.pageUrl === S.page.url) return;
  // The page chose this coin; it may be auto-unlocked only if a real user activation came with the change.
  const autoGrant = autoUnlockGate.grantForPageChange(S.page.activation);
  if (autoGrant && S.page.url) {
    pendingUrlGrant = { url: S.page.url, id: S.page.activation?.id ?? 0, hudTrusted: false };
  } else if (pendingUrlGrant && pendingUrlGrant.url !== S.page.url) {
    pendingUrlGrant = null;
  }
  const effectiveGrant = autoGrant || hasPendingUrlGrant(S.page.url);
  // 0ms cross-tab instant paint from shared light cache when navigating from Pulse/Trenches.
  const fastMint = S.page.explicitMint || (cands.length === 1 ? cands[0] : null);
  const cachedLight = fastMint ? api.peekLightCached?.(fastMint) : null;
  let fastPainted = false;
  if (cachedLight && S.scan.mint !== fastMint) {
    fastPainted = true;
    resetScanLiveUi(fastMint);
    const cachedSolUsd = api.peekSolUsdCached?.() || 0;
    if (cachedSolUsd > 0 && !S.market.solUsdPrice) S.market.solUsdPrice = cachedSolUsd;
    S.scan = {
      ...S.scan,
      mint: fastMint,
      source: "page",
      pageUrl: S.page.url,
      light: cachedLight,
      full: null,
      autoGrant: effectiveGrant,
      loading: false,
      error: "",
      wFilter: "all",
      closed: {},
    };
    pushInlineState();
    render();
  }
  let resolved = null;
  try {
    resolved = await api.resolveContext({
      candidates: cands,
      explicitMint: S.page.explicitMint,
      host: S.page.host,
      url: S.page.url,
      symbolHint: S.page.symbol,
    });
  } catch {
    resolved = null;
  }
  if (seq !== pageSeq) return;
  // One grant, one unlock: if the fast-paint coin already spent it, nothing is left for the resolved coin.
  const grantLeft = () => grantLeftAfterFastPaint({ fastPainted, fastMint, scan: S.scan, grant: effectiveGrant });

  if (!resolved) {
    let batch = null;
    try { batch = await api.scanLight(cands); } catch { batch = null; }
    if (seq !== pageSeq) return;
    const items = new Map((batch?.items ?? []).map((x) => [x.mint, x]));
    const known = cands.filter((c) => items.get(c)?.known);
    const mint = known[0] ?? cands.find((c) => /(pump|bonk|bags|moon)$/.test(c)) ?? cands[0];
    const pick = known.length > 1 ? known : [];
    if (mint === S.scan.mint && S.scan.source === "page") {
      S.scan.pick = pick;
      if (grantLeft()) S.scan.autoGrant = true;
      const nextLight = items.get(mint);
      if (nextLight) S.scan.light = nextLight;
      const knownLaunch = Boolean(nextLight && nextLight.known !== false && nextLight.notLaunchpadToken !== true && nextLight.coverage !== "cold_requires_pro");
      if (knownLaunch && !S.scan.full && !S.scan.unlocking && paid() && (api.isUnlockedToday(mint) || (S.settings.autoUnlock !== false && unlocksLeft() !== 0)) && mayAutoSpend(mint)) {
        loadFull();
      }
      pushInlineState();
      render();
      return;
    }
    openMint(mint, "page", items.get(mint) ?? null, pick, null, grantLeft());
    return;
  }

  const filtered = resolved.candidatesFiltered ?? [];
  const items = new Map((resolved.items ?? []).map((x) => [x.mint, x]));
  const known = filtered.filter((c) => items.get(c)?.known);
  const mint = resolved.primaryMint ?? known[0] ?? filtered[0] ?? null;
  if (!mint) {
    if (S.scan.source === "page") {
      resetScanLiveUi(null);
      S.scan = { ...S.scan, mint: null, light: null, full: null, error: "", pick: [], autoGrant: false };
      live?.setWatchedLight?.(null);
      pushInlineState();
      render();
    }
    return;
  }
  const pick = known.length > 1 ? known : [];
  const full = resolved.unlockedVerdict?.mint === mint ? resolved.unlockedVerdict : null;
  if (full) {
    if (full.quota && S.profile) S.profile = { ...S.profile, quota: { ...S.profile.quota, ...full.quota } };
    if (mint === S.scan.mint && S.scan.source === "page") {
      S.scan.pick = pick;
      S.scan.full = full;
      S.scan.light = null;
      S.scan.loading = false;
      S.scan.error = "";
      watchVerdict(full);
      void lookupBundleShelf(full);
      syncPendingScanPoll();
      syncFeed();
      pushInlineState();
      render();
      return;
    }
    openMint(mint, "page", items.get(mint) ?? null, pick, full, grantLeft());
    return;
  }
  if (mint === S.scan.mint && S.scan.source === "page") {
    S.scan.pick = pick;
    if (grantLeft()) S.scan.autoGrant = true;
    const nextLight = items.get(mint);
    if (nextLight) S.scan.light = nextLight;
    const knownLaunch = Boolean(nextLight && nextLight.known !== false && nextLight.notLaunchpadToken !== true && nextLight.coverage !== "cold_requires_pro");
    if (knownLaunch && !S.scan.full && !S.scan.unlocking && paid() && (api.isUnlockedToday(mint) || (S.settings.autoUnlock !== false && unlocksLeft() !== 0)) && mayAutoSpend(mint)) {
      loadFull();
    } else {
      syncPendingScanPoll();
      syncFeed();
    }
    pushInlineState();
    render();
    return;
  }
  openMint(mint, "page", items.get(mint) ?? null, pick, null, grantLeft());
}

/* ------------------------------------------------------------ scans */
let scanSeq = 0;
let lightTimer = 0;
let coldTimer = 0;
let deltaRefreshTimer = 0;
let deltaRefreshMint = null;
let pendingPollTimer = 0;
let pendingPollCount = 0;
let pendingPollMint = null;

function needsFastScanCompletion() {
  if (!S.signed || !S.scan.mint || S.scan.loading) return false;
  if (S.scan.full) {
    return S.scan.full.coverage === "partial"
      || ((S.scan.full.wallets?.length ?? 0) <= 1 && (S.scan.full.insiderBoughtBps ?? 0) === 0);
  }
  const l = S.scan.light;
  if (!l || l.notLaunchpadToken === true) return false;
  if (l.coverage === "retry_pending" || l.unrollPending === true || l.coverage === "partial") return true;
  return l.known === false && S.scan.source === "page";
}

function stopPendingScanPoll() {
  clearTimeout(pendingPollTimer);
  pendingPollTimer = 0;
}

function syncPendingScanPoll() {
  const mint = S.scan.mint;
  if (mint !== pendingPollMint) {
    pendingPollMint = mint;
    pendingPollCount = 0;
  }
  if (!needsFastScanCompletion() || pendingPollCount >= 22) {
    stopPendingScanPoll();
    return;
  }
  if (pendingPollTimer) return;
  pendingPollTimer = setTimeout(async () => {
    pendingPollTimer = 0;
    const target = S.scan.mint;
    if (!target || target !== pendingPollMint || !needsFastScanCompletion()) return;
    pendingPollCount += 1;
    if (document.hidden || S.scan.unlocking) {
      syncPendingScanPoll();
      return;
    }
    const seq = scanSeq;
    api.invalidateMintCache?.(target);
    try {
      if (S.scan.full && S.scan.full.mint === target) {
        const fresh = await api.scanFull(target);
        if (seq !== scanSeq || S.scan.mint !== target) return;
        if (fresh && fresh.coverage !== "retry_pending" && !fresh.notLaunchpadToken) {
          const prev = S.scan.full;
          const changed = fresh.coverage !== prev.coverage
            || fresh.launcher !== prev.launcher
            || fresh.insiderBoughtBps !== prev.insiderBoughtBps
            || fresh.insiderRemainingBps !== prev.insiderRemainingBps
            || (fresh.wallets?.length ?? 0) !== (prev.wallets?.length ?? 0);
          if (changed) {
            if (typeof fresh.solUsdPrice === "number" && fresh.solUsdPrice > 0) S.market.solUsdPrice = fresh.solUsdPrice;
            S.scan.full = fresh;
            watchVerdict(fresh);
            void lookupBundleShelf(fresh);
            pushInlineState();
            render();
          }
        }
      } else if (S.scan.light?.coverage === "retry_pending" && paid() && mayAutoSpend(target)) {
        await loadFull();
      } else {
        const b = await api.scanLight([target]);
        if (seq !== scanSeq || S.scan.mint !== target) return;
        if (typeof b?.solUsdPrice === "number" && b.solUsdPrice > 0) S.market.solUsdPrice = b.solUsdPrice;
        const item = b?.items?.[0] ?? null;
        if (item) {
          S.scan.light = item;
          pushInlineState();
          render();
          const knownLaunch = Boolean(item.known !== false && item.notLaunchpadToken !== true && item.coverage !== "cold_requires_pro");
          if (knownLaunch && paid() && !S.scan.full && !S.scan.unlocking && (api.isUnlockedToday(target) || (S.settings.autoUnlock !== false && unlocksLeft() !== 0)) && mayAutoSpend(target)) {
            await loadFull();
            return;
          }
        }
      }
    } catch (err) {
      void err;
    }
    syncPendingScanPoll();
    syncFeed();
  }, 2_500);
}

function scheduleFullDeltaRefresh(mint, allowUnlock = false) {
  if (!mint || !S.signed || !paid()) return;
  deltaRefreshMint = mint;
  clearTimeout(deltaRefreshTimer);
  deltaRefreshTimer = setTimeout(async () => {
    deltaRefreshTimer = 0;
    const target = deltaRefreshMint;
    if (!target || S.scan.mint !== target) return;
    if (S.scan.unlocking) {
      scheduleFullDeltaRefresh(target, allowUnlock);
      return;
    }
    if (!S.scan.full) {
      if (allowUnlock && mayAutoSpend(target)) void loadFull();
      return;
    }
    const seq = scanSeq;
    try {
      const fresh = await api.scanFull(target);
      if (seq !== scanSeq || S.scan.mint !== target || !fresh || fresh.coverage === "retry_pending" || fresh.notLaunchpadToken) return;
      if (typeof fresh.solUsdPrice === "number" && fresh.solUsdPrice > 0) S.market.solUsdPrice = fresh.solUsdPrice;
      S.scan.full = fresh;
      watchVerdict(fresh);
      void lookupBundleShelf(fresh);
      syncPendingScanPoll();
      syncFeed();
      pushInlineState();
      render();
    } catch (err) {
      void err;
    }
  }, 400);
}

/*
 * Sniper balances change without a live event (only insider moves are pushed), so while the open coin is
 * on the exit watch and has snipers we re-read it on a slow timer. Re-opening a coin unlocked today is
 * free; the guards below make sure this timer can never be the thing that spends an unlock (a coin that
 * is no longer on today's list, or the minutes around the UTC day change, are skipped).
 */
const SNIPER_REFRESH_MS = 10_000;
const DAY_EDGE_GUARD_MS = 3 * 60_000;
let sniperRefreshBusy = false;
async function refreshSniperBalances() {
  const f = S.scan.full;
  if (sniperRefreshBusy || deltaRefreshTimer || document.hidden || S.screen !== "scan" || S.scan.unlocking) return;
  if (!f?.mint || S.scan.mint !== f.mint || !S.signed || !paid()) return;
  if (!chainBalancesLive(f, f.mint) || !sniperRows(f).length || !api.isUnlockedToday(f.mint)) return;
  const intoDay = Date.now() % 86_400_000;
  if (intoDay < DAY_EDGE_GUARD_MS || intoDay > 86_400_000 - DAY_EDGE_GUARD_MS) return;
  sniperRefreshBusy = true;
  const seq = scanSeq;
  try {
    // Only ever a re-read of the coin already open in full and unlocked today, never a first unlock.
    if (S.scan.full !== f || !api.isUnlockedToday(f.mint)) return;
    const fresh = await api.scanFull(f.mint);
    if (seq !== scanSeq || S.scan.full !== f || fresh?.mint !== f.mint || !Array.isArray(fresh.snipers)) return;
    S.scan.full = { ...f, snipers: fresh.snipers };
    pushInlineState();
    render();
  } catch (err) {
    void err;
  } finally {
    sniperRefreshBusy = false;
  }
}
setInterval(() => { void refreshSniperBalances(); }, SNIPER_REFRESH_MS);

/** `autoGrant`: a real user action (or activation) opened this coin, so one automatic unlock is allowed. */
async function openMint(mint, source, light = null, pick = [], full = null, autoGrant = false) {
  const seq = ++scanSeq;
  clearTimeout(coldTimer);
  clearTimeout(deltaRefreshTimer);
  stopPendingScanPoll();
  pendingPollMint = mint;
  pendingPollCount = 0;
  deltaRefreshTimer = 0;
  deltaRefreshMint = null;
  if (S.market.mint !== mint) {
    S.market = { ...S.market, mint, marketCapUsd: null, marketCapSol: null, holders: {} };
  }
  if (scanLiveUi.mint !== mint) {
    resetScanLiveUi(mint);
  }
  if (typeof full?.solUsdPrice === "number" && full.solUsdPrice > 0) {
    S.market.solUsdPrice = full.solUsdPrice;
  }
  S.scan = {
    mint,
    source,
    pageUrl: S.page.url,
    light: full ? null : light,
    full,
    loading: !full && !light,
    unlocking: false,
    error: "",
    wFilter: "all",
    closed: {},
    pick,
    autoGrant,
  };
  live?.setWatchedLight?.(mint);
  if (full) {
    watchVerdict(full);
    void lookupBundleShelf(full);
    syncPendingScanPoll();
    syncFeed();
    pushInlineState();
    render();
    return;
  }
  pushInlineState();
  render();
  if (!light) {
    try {
      const b = await api.scanLight([mint]);
      if (seq !== scanSeq) return;
      if (typeof b?.solUsdPrice === "number" && b.solUsdPrice > 0) S.market.solUsdPrice = b.solUsdPrice;
      S.scan.light = b.items?.[0] ?? null;
    } catch (err) {
      if (seq !== scanSeq) return;
      S.scan.error = errText(err, SCAN_ERRORS);
    }
    S.scan.loading = false;
    pushInlineState();
    render();
  }
  const v = S.scan.light;
  const knownLaunch = Boolean(v && v.known !== false && v.notLaunchpadToken !== true && v.coverage !== "cold_requires_pro");
  const canAutoUnlock = paid() && (
    api.isUnlockedToday(mint) ||
    (S.settings.autoUnlock !== false && knownLaunch && unlocksLeft() !== 0)
  ) && S.scan.mint === mint && mayAutoSpend(mint);
  if (canAutoUnlock) {
    loadFull();
  } else {
    syncPendingScanPoll();
    syncFeed();
  }
}

async function loadFull({ cold = false } = {}) {
  const mint = S.scan.mint;
  if (!mint) return;
  const seq = scanSeq;
  S.scan.unlocking = true;
  S.scan.error = "";
  render();
  try {
    const v = await api.scanFull(mint, { cold });
    if (seq !== scanSeq) return;
    if (typeof v.solUsdPrice === "number" && v.solUsdPrice > 0) S.market.solUsdPrice = v.solUsdPrice;
    if (v.quota && S.profile) S.profile = { ...S.profile, quota: { ...S.profile.quota, ...v.quota } };
    if (v.coverage === "retry_pending") {
      const prevLight = S.scan.light ?? {};
      S.scan.light = {
        ...prevLight,
        mint,
        known: true,
        coverage: "retry_pending",
        unrollPending: Boolean(v.unrollPending ?? true),
        ...(v.name != null ? { name: v.name } : {}),
        ...(v.symbol != null ? { symbol: v.symbol } : {}),
        ...(v.imageUrl != null ? { imageUrl: v.imageUrl } : {}),
        ...(v.birthSlot != null ? { birthSlot: v.birthSlot } : {}),
        ...(v.deployedAtMs != null ? { deployedAtMs: v.deployedAtMs } : {}),
        ...(v.venue != null ? { venue: v.venue } : {}),
        ...(v.launcher != null && prevLight.launcher == null ? { launcher: v.launcher } : {}),
        ...(v.confidence ? { confidence: v.confidence } : {}),
        ...(v.insiderBoughtBps ? { insiderBoughtBps: v.insiderBoughtBps } : {}),
        ...(v.insiderRemainingBps ? { insiderRemainingBps: v.insiderRemainingBps } : {}),
        ...(Array.isArray(v.flags) && v.flags.length ? { flags: v.flags } : {}),
      };
      live?.setWatchedLight?.(mint);
      live?.track?.({
        mint,
        launcher: S.scan.light.launcher ?? v.launcher,
        insiderBoughtBps: S.scan.light.insiderBoughtBps ?? 0,
        insiderRemainingBps: S.scan.light.insiderRemainingBps ?? 0,
        flags: S.scan.light.flags ?? [],
        confidence: S.scan.light.confidence ?? 0,
        watchUntilMs: S.scan.light.watchUntilMs ?? null,
        watchActive: true,
      });
      clearTimeout(coldTimer);
      coldTimer = setTimeout(() => { if (seq === scanSeq) loadFull(); }, 6000);
    } else if (v.notLaunchpadToken) {
      clearTimeout(coldTimer);
      S.scan.full = null;
      S.scan.light = {
        ...(S.scan.light ?? {}),
        mint,
        known: false,
        coverage: "cold_requires_pro",
        notLaunchpadToken: true,
      };
    } else {
      clearTimeout(coldTimer);
      S.scan.full = v;
      S.scan.light = null;
      watchVerdict(v);
      broadcastFullVerdict(v);
      void lookupBundleShelf(v);
    }
  } catch (err) {
    if (seq !== scanSeq) return;
    if (err.code === "upgrade_required") refreshProfile();
    S.scan.error = errText(err, SCAN_ERRORS);
  }
  S.scan.unlocking = false;
  syncPendingScanPoll();
  syncFeed();
  pushInlineState();
  render();
}

/** Keep the light verdict fresh while it is on screen (holdings move). */
function startLightRefresh() {
  clearInterval(lightTimer);
  lightTimer = setInterval(async () => {
    if (document.hidden || S.screen !== "scan" || !S.scan.mint || S.scan.full || S.scan.loading || S.scan.unlocking) return;
    const seq = scanSeq;
    const target = S.scan.mint;
    try {
      const b = await api.scanLight([target]);
      if (seq !== scanSeq || !b.items?.[0]) return;
      const item = b.items[0];
      if (typeof b?.solUsdPrice === "number" && b.solUsdPrice > 0) S.market.solUsdPrice = b.solUsdPrice;
      S.scan.light = item;
      pushInlineState();
      const knownLaunch = Boolean(item.known !== false && item.notLaunchpadToken !== true && item.coverage !== "cold_requires_pro");
      if (knownLaunch && paid() && !S.scan.full && (api.isUnlockedToday(target) || (S.settings.autoUnlock !== false && unlocksLeft() !== 0)) && mayAutoSpend(target)) {
        loadFull();
        return;
      }
      if (!S.scan.full) render();
    } catch (err) {
      void err;
    }
  }, 20_000);
}

/* ------------------------------------------------------------ live line */
let live = null;
let liveOffs = [];
let feedOff = null;
let hiddenDisconnectTimer = 0;
const HIDDEN_IDLE_DISCONNECT_MS = 20_000;

function startLive() {
  clearTimeout(hiddenDisconnectTimer);
  hiddenDisconnectTimer = 0;
  stopLive();
  const visible = document.visibilityState === "visible";
  if (!visible) { S.live.status = "off"; return; }
  live = createLive({ api, canStream: S.signed && paid() });
  S.live.status = live.status();
  liveOffs = [
    live.on("status", ({ state, reason }) => {
      S.live.status = state;
      if (reason === "upgrade_required" || reason === "plan_expired") refreshProfile();
      render();
    }),
    live.on("plan_updated", () => { refreshProfile(); }),
    live.on("mint_state_delta", onDelta),
    live.on("dump", onDump),
    live.on("baton_alert", (f) => { S.live.baton = f; if (S.screen === "live") render(); }),
    live.on("tick", onTick),
    live.on("feed_error", () => { S.live.feedError = true; }),
  ];
  for (const u of activeWatch()) if (!S.muted.has(u.mint)) live.track({ mint: u.mint, launcher: u.launcher, watchUntilMs: u.watchUntilMs, ...(S.watch.get(u.mint) ? { insiderBoughtBps: S.watch.get(u.mint).boughtBps, insiderRemainingBps: S.watch.get(u.mint).remainingBps } : {}) });
  if (S.scan.mint) live.setWatchedLight?.(S.scan.mint);
  syncFeed();
}

function stopLive() {
  for (const off of liveOffs) off();
  liveOffs = [];
  feedOff?.();
  feedOff = null;
  live?.dispose();
  live = null;
}

/** The public launch feed polls while Live is on screen, on Axiom / Terminal pages, or while waiting on a new coin scan. */
function syncFeed() {
  const isTerminalHost = /(?:^|\.)padre\.gg$/i.test(S.page.host);
  const isAxiomFeed = /(?:^|\.)axiom\.trade$/i.test(S.page.host);
  const onFeedPage = isTerminalHost || isAxiomFeed;
  const want = Boolean(live && ((S.signed && S.screen === "live") || (S.settings.inlineLabels !== false && onFeedPage) || needsFastScanCompletion()));
  if (want && !feedOff) {
    feedOff = live.on("snapshot", (snap) => {
      S.live.feedError = false;
      const before = S.live.snapshot;
      S.live.snapshot = snap;
      if (S.settings.inlineLabels !== false && Array.isArray(snap?.recentDeploys) && snap.recentDeploys.length) {
        toParent({ sx: "inlineFeedCards", cards: snap.recentDeploys.slice(0, 60) });
      }
      if (S.scan.mint && Array.isArray(snap?.recentDeploys)) {
        const hit = snap.recentDeploys.find((c) => c?.mint === S.scan.mint);
        if (hit) {
          if (!S.scan.full && S.scan.light?.known === false && !S.scan.unlocking && paid() && S.settings.autoUnlock !== false && mayAutoSpend(S.scan.mint)) {
            api.invalidateMintCache?.(S.scan.mint);
            void loadFull();
          } else if (S.scan.full && S.scan.full.coverage === "partial" && (hit.launcher !== S.scan.full.launcher || (hit.roundedClusterBoughtPct ?? 0) * 100 > (S.scan.full.insiderBoughtBps ?? 0))) {
            api.invalidateMintCache?.(S.scan.mint);
            scheduleFullDeltaRefresh(S.scan.mint, true);
          }
        }
      }
      if (S.live.paused) {
        S.live.held += Math.max(0, (snap.totals?.launchesLast1h ?? 0) - (before?.totals?.launchesLast1h ?? 0));
        if (S.mode === "pill") render();
        return;
      }
      S.live.shown = snap;
      if (S.screen === "live" || S.mode === "pill") render();
    });
  } else if (!want && feedOff) {
    feedOff();
    feedOff = null;
  }
}

function watchVerdict(v) {
  const prev = S.watch.get(v.mint);
  S.watch.set(v.mint, { mint: v.mint, launcher: v.launcher, boughtBps: v.insiderBoughtBps, remainingBps: v.insiderRemainingBps, updatedAtMs: Date.now(), watchUntilMs: v.watchUntilMs ?? prev?.watchUntilMs ?? null });
  if (live && v.watchActive !== false && !S.muted.has(v.mint)) live.track(v);
}

function onDelta(f) {
  api.invalidateMintCache?.(f.mint);
  if (S.settings.inlineLabels !== false) {
    toParent({ sx: "inlineMintDelta", delta: f });
  }
  if (S.watch.has(f.mint) || live?.state?.(f.mint)) {
    const w = S.watch.get(f.mint) ?? { mint: f.mint };
    S.watch.set(f.mint, {
      ...w,
      ...(f.launcher ? { launcher: f.launcher } : {}),
      boughtBps: f.insiderBoughtBps,
      remainingBps: f.insiderRemainingBps,
      updatedAtMs: f.updatedAtMs ?? Date.now(),
    });
  }
  const deltaFinishedPending = f.coverage ? f.coverage !== "retry_pending" : Boolean(f.launcher || (f.insiderBoughtBps ?? 0) > 0);
  if (S.scan.mint === f.mint && S.scan.light?.coverage === "retry_pending" && deltaFinishedPending) {
    clearTimeout(coldTimer);
    coldTimer = 0;
    if (S.scan.unlocking) scheduleFullDeltaRefresh(f.mint, true);
    else if (mayAutoSpend(f.mint)) loadFull();
    return;
  }
  if (S.scan.light?.mint === f.mint) {
    const wasIncomplete = S.scan.light.known === false || S.scan.light.unrollPending === true || S.scan.light.coverage === "retry_pending";
    S.scan.light = {
      ...S.scan.light,
      known: true,
      ...(f.name !== undefined ? { name: f.name } : {}),
      ...(f.symbol !== undefined ? { symbol: f.symbol } : {}),
      ...(f.launcher !== undefined ? { launcher: f.launcher } : {}),
      ...(f.coverage !== undefined ? { coverage: f.coverage } : {}),
      insiderBoughtBps: f.insiderBoughtBps,
      insiderRemainingBps: f.insiderRemainingBps,
      linkedWalletCount: f.linkedWalletCount ?? S.scan.light.linkedWalletCount,
      flags: f.flags ?? S.scan.light.flags,
      confidence: f.confidence ?? S.scan.light.confidence,
      updatedAtMs: f.updatedAtMs ?? S.scan.light.updatedAtMs,
      unrollPending: false,
    };
    if (wasIncomplete && !S.scan.full && paid() && (api.isUnlockedToday(f.mint) || (S.settings.autoUnlock !== false && unlocksLeft() !== 0))) {
      if (S.scan.unlocking) scheduleFullDeltaRefresh(f.mint, true);
      else if (mayAutoSpend(f.mint)) loadFull();
    }
  }
  if (S.scan.full?.mint === f.mint) {
    const prevRemaining = S.scan.full.insiderRemainingBps;
    const prevBought = S.scan.full.insiderBoughtBps;
    const prevLauncher = S.scan.full.launcher;
    const prevCoverage = S.scan.full.coverage;
    let nextWallets = S.scan.full.wallets;
    if (Array.isArray(f.topSellers) && f.topSellers.length > 0 && Array.isArray(nextWallets)) {
      const sellerMap = new Map(f.topSellers.map((s) => [s.pubkey, s]));
      nextWallets = nextWallets.map((w) => {
        const hit = sellerMap.get(w.pubkey);
        if (!hit) return w;
        return {
          ...w,
          boughtBps: typeof hit.boughtBps === "number" ? hit.boughtBps : w.boughtBps,
          remainingBps: typeof hit.remainingBps === "number" ? hit.remainingBps : w.remainingBps,
        };
      });
    }
    S.scan.full = {
      ...S.scan.full,
      ...(f.name !== undefined ? { name: f.name } : {}),
      ...(f.symbol !== undefined ? { symbol: f.symbol } : {}),
      ...(f.launcher !== undefined ? { launcher: f.launcher } : {}),
      ...(f.coverage !== undefined ? { coverage: f.coverage } : {}),
      insiderBoughtBps: f.insiderBoughtBps,
      insiderRemainingBps: f.insiderRemainingBps,
      wallets: nextWallets,
      flags: f.flags ?? S.scan.full.flags,
      confidence: f.confidence ?? S.scan.full.confidence,
      unrollPending: false,
    };
    const needsWalletRefresh = f.insiderRemainingBps !== prevRemaining
      || f.insiderBoughtBps !== prevBought
      || (f.launcher && f.launcher !== prevLauncher)
      || (f.coverage && f.coverage !== prevCoverage)
      || prevCoverage === "partial"
      || (Array.isArray(S.scan.full?.wallets) && S.scan.full.wallets.some((w) => (w.boughtBps ?? 0) >= 20 && (w.boughtBps ?? 0) > (w.remainingBps ?? 0) && !w.soldSolLamports));
    if (needsWalletRefresh) {
      scheduleFullDeltaRefresh(f.mint);
    }
  }
  syncPendingScanPoll();
  if (S.scan.light?.mint === f.mint || S.scan.full?.mint === f.mint) pushInlineState();
  if (S.screen === "live" || S.screen === "scan" || S.mode === "pill") render();
}

function onDump(d) {
  if (S.muted.has(d.mint)) return;
  const w = S.watch.get(d.mint);
  S.live.lastDump = { mint: d.mint, fromBps: w?.boughtBps ?? 0, toBps: w?.remainingBps ?? 0, atMs: Date.now() };
  toParent({ sx: "inlineDump", dump: d });
  render();
  if (S.settings.exitAlerts && chrome.notifications?.create) {
    const L = w?.launcher ? launcherLabel(w.launcher) : null;
    chrome.notifications.create({
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/128.png"),
      title: `Insiders are selling ${short(d.mint)}`,
      message: `${L ? `${L} wallets` : "Insider wallets"} sold ${pctOf(d.dropBps)}% of supply. They hold ${pctOf(w?.remainingBps ?? 0)}% now.`,
      priority: 2,
    }, () => void chrome.runtime.lastError);
  }
}

/** Once a second: ages and countdowns, without a full render. */
function onTick() {
  const now = Date.now();
  for (const el of hud.querySelectorAll("[data-age]")) el.textContent = ageShort(Number(el.dataset.age), now);
  let rerender = false;
  for (const el of hud.querySelectorAll("[data-until]")) {
    const left = Number(el.dataset.until) - now;
    if (left <= 0) {
      if (el.dataset.rerender) rerender = true;
      if (el.dataset.done) el.textContent = el.dataset.done;
      continue;
    }
    el.textContent = (el.dataset.fmt ?? "{t}").replace("{t}", clock(left)).replace("{c}", countdown(left));
  }
  if (rerender) render();
}
// The sign-in screen has no live line yet: tick its countdowns here.
setInterval(() => { if (!live) onTick(); }, 1000);

/* ------------------------------------------------------------ wallets */
let walletsAbort = null;
let walletsTimer = 0;
async function loadWallets() {
  if (!canExport()) return;
  const W = S.wallets;
  walletsAbort?.abort();
  walletsAbort = new AbortController();
  W.loading = true;
  W.error = "";
  render();
  try {
    const d = await api.walletsCatalog({
      scope: "all",
      sort: "unmasked_desc",
      limit: 100,
      source: W.source !== "all" ? W.source : undefined,
      tier: W.tier !== "all" ? W.tier : undefined,
      minAgeDays: W.age30 ? 30 : undefined,
      minSol: W.sol05 ? 0.05 : undefined,
      search: W.q.trim() || undefined,
    }, walletsAbort.signal);
    W.data = d;
    if (Array.isArray(d?.items) && d.items.length) {
      rememberShelfItems(d.items);
      api.saveSharedShelf?.(d.items, { fullCatalog: W.source === "all" && W.tier === "all" && !W.q.trim() });
      if (S.settings.inlineLabels !== false) toParent({ sx: "inlineShelfWallets", items: d.items });
    }
    const keep = new Set(d.items.map((x) => x.pubkey));
    for (const k of [...W.sel]) if (!keep.has(k)) W.sel.delete(k);
  } catch (err) {
    if (err?.name === "AbortError") return;
    W.error = err.code === "upgrade_required" ? "Unmasked wallets come with Pro." : errText(err, SCAN_ERRORS);
  }
  W.loading = false;
  render();
}

function walletExport(format) {
  const W = S.wallets;
  const rows = (W.data?.items ?? []).filter((w) => !W.sel.size || W.sel.has(w.pubkey));
  const tag = (W.prefix || "sx").trim();
  const name = (i) => `${tag}-${String(i + 1).padStart(2, "0")}`;
  const emoji = (w) => W.emoji.trim() || (w.state === "acquired" ? "🎯" : w.state === "launched" ? "🚨" : "👀");
  const items = format === "axiom"
    ? rows.map((w, i) => ({ trackedWalletAddress: w.pubkey, name: name(i), emoji: emoji(w), alertsOnToast: true, alertsOnBubble: true, groups: [...new Set(["snitchx", tag])] }))
    : rows.map((w, i) => ({ address: w.pubkey, label: name(i), tag }));
  return { json: JSON.stringify(items, null, 2), count: items.length };
}

let kolDirAbort = null;
let kolDirTimer = 0;
async function loadKolDir() {
  if (!S.signed) return;
  const K = S.kolDir;
  kolDirAbort?.abort();
  kolDirAbort = new AbortController();
  K.loading = true;
  K.error = "";
  render();
  try {
    const d = await api.kolDirectory({
      platform: K.platform !== "all" ? K.platform : undefined,
      hasSideWallets: K.hasSides ? "true" : undefined,
      sort: K.sort || "pnl30d_desc",
      search: K.q.trim() || undefined,
      limit: 60,
      offset: K.offset || 0,
    }, kolDirAbort.signal);
    K.data = d;
  } catch (err) {
    if (err?.name === "AbortError") return;
    K.error = errText(err, SCAN_ERRORS);
  }
  K.loading = false;
  render();
}

/* ------------------------------------------------------------ account */
async function refreshProfile() {
  const wasPaid = paid();
  const wasExport = canExport();
  try {
    S.profile = await api.me();
    S.account.error = "";
  } catch (err) {
    if (err.status !== 401) S.account.error = errText(err, {});
  }
  if (wasPaid !== paid() || wasExport !== canExport()) {
    startLive();
    startInlineShelfSync();
  }
  pushInlineState();
  render();
}

async function afterSignIn() {
  S.signed = true;
  try {
    const boot = await api.bootstrap();
    if (boot?.profile) {
      S.profile = boot.profile;
      S.account.error = "";
    }
    if (boot?.deploysSnapshot) {
      const snap = boot.deploysSnapshot;
      const gen = snap.generatedAtMs ?? Date.now();
      const cards = (snap.recentDeploys ?? []).map((c) => ({ ...c, detectedAtMs: gen - c.ageSec * 1000 }));
      const enriched = { ...snap, recentDeploys: cards };
      S.live.snapshot = enriched;
      if (!S.live.paused) S.live.shown = enriched;
      if (S.settings.inlineLabels !== false && cards.length) {
        toParent({ sx: "inlineFeedCards", cards: cards.slice(0, 60) });
      }
    }
  } catch (err) {
    void err;
    await refreshProfile();
    try { await api.syncUnlockedToday(); } catch (syncErr) { void syncErr; }
  }
  startLive();
  startInlineShelfSync();
  if (S.scan.mint && paid() && !S.scan.full && (api.isUnlockedToday(S.scan.mint) || (S.settings.autoUnlock !== false && S.scan.light?.known && !S.scan.light?.notLaunchpadToken && unlocksLeft() !== 0)) && mayAutoSpend(S.scan.mint)) loadFull();
  else if (S.page.candidates.length && !S.scan.mint) resolvePageMint();
  pushInlineState();
  render();
}

function signedOut() {
  S.signed = false;
  S.profile = null;
  S.watch.clear();
  S.shelf.clear();
  S.kols.clear();
  checkedBundleShelfMints.clear();
  stopPendingScanPoll();
  S.scan.full = null;
  S.wallets.data = null;
  S.wallets.sel.clear();
  S.kolDir.data = null;
  S.kolDir.offset = 0;
  S.kolDir.expanded = null;
  S.auth = { ...S.auth, step: "email", password: "", error: "", pairing: false, sending: false, verifying: false, otp: ["", "", "", "", "", ""] };
  stopInlineShelfSync();
  startLive();
  pushInlineState();
  render();
}

/* ------------------------------------------------------------ sign in */
async function pairWithCode(rawCode) {
  const a = S.auth;
  const code = (rawCode ?? document.getElementById("pair")?.value ?? a.pairCode).trim();
  if (!/^sxh_[A-Za-z0-9_-]{32,64}$/.test(code)) {
    a.error = "Paste a valid sxh_ pairing code from app.snitchx.io.";
    render();
    return;
  }
  if (a.pairing) return;
  a.pairCode = code;
  a.pairing = true;
  a.error = "";
  render();
  try {
    await api.exchangeHandoff({ handoffCode: code });
    a.pairing = false;
    a.pairCode = "";
    a.showPair = false;
    a.step = "email";
    S.screen = "scan";
  } catch (err) {
    a.pairing = false;
    a.error = errText(err, AUTH_ERRORS);
    render();
  }
}

async function sendCode() {
  const a = S.auth;
  a.email = (document.getElementById("em")?.value ?? a.email).trim();
  a.invite = (document.getElementById("inv")?.value ?? a.invite).trim();
  if (/^sxh_[A-Za-z0-9_-]{32,64}$/.test(a.email)) {
    a.showPair = true;
    a.pairCode = a.email;
    a.email = "";
    return pairWithCode(a.pairCode);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) { a.error = "Enter the email you use for snitchx."; render(); return; }
  a.sending = true;
  a.error = "";
  render();
  try {
    a.challenge = await api.requestCode({ email: a.email, inviteCode: a.invite.replace(/^.*@/, "") || undefined });
    if (a.challenge?.status === "password_required") {
      a.step = "password";
      a.password = "";
    } else {
      a.step = "code";
      a.otp = ["", "", "", "", "", ""];
    }
  } catch (err) {
    a.error = errText(err, AUTH_ERRORS);
    if (err.code === "invite_required") a.showInvite = true;
  }
  a.sending = false;
  render();
  if (a.step === "password") document.getElementById("pw")?.focus();
  else if (a.step === "code") hud.querySelector('[data-otp="0"]')?.focus();
}

async function loginWithPassword() {
  const a = S.auth;
  const pw = document.getElementById("pw")?.value ?? a.password;
  if (/^sxh_[A-Za-z0-9_-]{32,64}$/.test(pw.trim())) {
    a.password = "";
    a.showPair = true;
    a.pairCode = pw.trim();
    return pairWithCode(a.pairCode);
  }
  if (!pw || pw.length < 8) {
    a.error = "Enter your password (at least 8 characters).";
    render();
    return;
  }
  if (a.verifying) return;
  a.password = pw;
  a.verifying = true;
  a.error = "";
  render();
  try {
    await api.loginPassword({ email: a.email, password: pw });
    a.verifying = false;
    a.password = "";
    a.step = "email";
    S.screen = "scan";
  } catch (err) {
    a.verifying = false;
    a.error = errText(err, AUTH_ERRORS);
    render();
    document.getElementById("pw")?.focus();
  }
}

async function verify() {
  const a = S.auth;
  const code = a.otp.join("");
  if (code.length !== 6 || a.verifying) return;
  a.verifying = true;
  a.error = "";
  render();
  try {
    await api.verifyCode({ email: a.email, code, challengeId: a.challenge?.challengeId });
    // api.verifyCode tells every HUD (this one too) through onSessionChange → afterSignIn.
    a.verifying = false;
    a.step = "email";
    S.screen = "scan";
  } catch (err) {
    a.verifying = false;
    a.error = errText(err, AUTH_ERRORS);
    if (
      err.code === "invalid_otp_code" ||
      err.code === "invalid_or_expired_otp" ||
      err.code === "otp_expired" ||
      err.code === "otp_max_attempts"
    ) {
      a.otp = ["", "", "", "", "", ""];
    }
    render();
    hud.querySelector('[data-otp="0"]')?.focus();
  }
}

/* ------------------------------------------------------------ settings */
async function loadSettings() {
  const got = await chrome.storage.sync.get(SETTINGS_KEY).catch(() => ({}));
  S.settings = { ...S.settings, ...(got[SETTINGS_KEY] ?? {}) };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes[SETTINGS_KEY]) {
      S.settings = { ...S.settings, ...(changes[SETTINGS_KEY].newValue ?? {}) };
      pushInlineState();
      syncFeed();
      if (S.signed) startInlineShelfSync();
      else stopInlineShelfSync();
      render();
    }
  });
}
const saveSettings = () => chrome.storage.sync.set({ [SETTINGS_KEY]: S.settings }).catch(() => {});

/* ------------------------------------------------------------ events */
hud.addEventListener("load", (e) => {
  const el = e.target;
  if (el?.tagName === "IMG" && (el.parentElement?.classList.contains("c-av") || el.parentElement?.classList.contains("k-av")) && el.naturalWidth > 0) {
    mapSetBounded(imgState, el.getAttribute("src"), "ok");
    el.parentElement.classList.add("loaded");
  }
}, true);
hud.addEventListener("error", (e) => {
  const el = e.target;
  if (el?.tagName === "IMG" && (el.parentElement?.classList.contains("c-av") || el.parentElement?.classList.contains("k-av"))) {
    const src = el.getAttribute("src");
    const misses = imgMisses.get(src) ?? 0;
    mapSetBounded(imgMisses, src, misses + 1);
    mapSetBounded(imgState, src, Date.now() + (misses === 0 ? 15_000 : 300_000));
    const fallback = el.dataset.fallback;
    if (fallback && fallback !== src) {
      delete el.dataset.fallback;
      el.setAttribute("src", fallback);
      return;
    }
    el.remove();
  }
}, true);

hud.addEventListener("pointerdown", handleHudTrustedGesture, { capture: true, passive: true });
hud.addEventListener("keydown", handleHudTrustedGesture, { capture: true, passive: true });

hud.addEventListener("click", (e) => {
  // Opening a coin or unlocking can spend a daily unlock; only a real user gesture may do that.
  if (e.isTrusted !== true) return;
  const b = e.target.closest("[data-act]");
  if (!b || b.disabled) return;
  const k = b.dataset.k;
  switch (b.dataset.act) {
    case "minimize": return setMode("pill");
    case "expand": return setMode("open");
    case "close": return toParent({ sx: "close" });
    case "screen":
      S.screen = k;
      S.account.confirm = null;
      if (k === "wallets" && !S.wallets.data) loadWallets();
      if (k === "kols" && !S.kolDir.data) loadKolDir();
      if (k === "account") refreshProfile();
      syncFeed();
      return render();
    case "copy": return copy(b.dataset.v, "Copied");
    case "showInvite": S.auth.showInvite = true; render(); return document.getElementById("inv")?.focus();
    case "showPair": S.auth.showPair = true; render(); return document.getElementById("pair")?.focus();
    case "showPairFromPw": S.auth = { ...S.auth, step: "email", password: "", showPair: true, error: "" }; render(); return document.getElementById("pair")?.focus();
    case "showOtp": S.auth = { ...S.auth, step: "code", password: "", error: "", otp: ["", "", "", "", "", ""] }; render(); return hud.querySelector('[data-otp="0"]')?.focus();
    case "authBack": S.auth = { ...S.auth, step: "email", password: "", error: "", otp: ["", "", "", "", "", ""] }; return render();
    case "resend": return sendCode();
    case "verify": return verify();
    case "pickMint": return openMint(k, "page", null, S.scan.pick, null, true);
    case "openMint": S.screen = "scan"; syncFeed(); return openMint(k, "paste", null, [], null, true);
    case "unlock": return loadFull();
    case "cold": return loadFull({ cold: true });
    case "wFilter": S.scan.wFilter = k; return render();
    case "folder": {
      const hasPrimary = (S.scan.full?.wallets ?? []).some((w) => {
        const g = walletGroup(w);
        return g === "dev" || g === "bundle";
      });
      const defClosed = k === "outside" && hasPrimary && (S.scan.wFilter ?? "all") === "all";
      const curClosed = S.scan.closed?.[k] !== undefined ? Boolean(S.scan.closed[k]) : defClosed;
      S.scan.closed = { ...S.scan.closed, [k]: !curClosed };
      return render();
    }
    case "tracker": {
      const ex = S.scan.full?.trackerExport?.[k];
      if (!ex?.length) return;
      return copy(JSON.stringify(ex, null, 2), `Copied ${ex.length} wallets · import them in ${k === "axiom" ? "Axiom" : "Terminal"}`);
    }
    case "sw": {
      if (k === "watch") {
        const m = S.scan.full?.mint;
        if (!m) return;
        if (S.muted.has(m) || !S.watch.has(m)) { S.muted.delete(m); watchVerdict(S.scan.full); } else { S.muted.add(m); live?.untrack(m); }
        return render();
      }
      S.settings[k] = !S.settings[k];
      saveSettings();
      if (k === "inlineLabels") {
        pushInlineState();
        syncFeed();
        if (S.signed) startInlineShelfSync();
        else stopInlineShelfSync();
      }
      if (k === "autoUnlock" && S.settings.autoUnlock && S.signed && paid() && S.scan.mint && !S.scan.full && S.scan.light?.known && !S.scan.light?.notLaunchpadToken) {
        loadFull();
      }
      return render();
    }
    case "liveTab": S.live.tab = k; return render();
    case "venue": S.live.venue = k; return render();
    case "pause":
      S.live.paused = !S.live.paused;
      if (!S.live.paused) { S.live.shown = S.live.snapshot; S.live.held = 0; }
      return render();
    case "wsource": S.wallets.source = k; return loadWallets();
    case "wtier": S.wallets.tier = k; return loadWallets();
    case "wflt": S.wallets[k] = !S.wallets[k]; return loadWallets();
    case "sel": { const sel = S.wallets.sel; sel.has(k) ? sel.delete(k) : sel.add(k); return render(); }
    case "selAll": {
      const rows = S.wallets.data?.items ?? [];
      const all = rows.length && rows.every((w) => S.wallets.sel.has(w.pubkey));
      S.wallets.sel = all ? new Set() : new Set(rows.map((w) => w.pubkey));
      return render();
    }
    case "wcopy": {
      const { json, count } = walletExport(k);
      return copy(json, `Copied ${count} wallets for ${k === "axiom" ? "Axiom" : "Terminal"}`);
    }
    case "kplat":
      S.kolDir.platform = k;
      S.kolDir.offset = 0;
      S.kolDir.expanded = null;
      return loadKolDir();
    case "ksides":
      S.kolDir.hasSides = !S.kolDir.hasSides;
      if (S.kolDir.hasSides && S.kolDir.sort === "pnl30d_desc") S.kolDir.sort = "side_wallets_desc";
      S.kolDir.offset = 0;
      S.kolDir.expanded = null;
      return loadKolDir();
    case "ksort":
      S.kolDir.sort = k;
      S.kolDir.offset = 0;
      return loadKolDir();
    case "kprev":
      S.kolDir.offset = Math.max(0, (S.kolDir.offset || 0) - 60);
      S.kolDir.expanded = null;
      return loadKolDir();
    case "knext":
      S.kolDir.offset = (S.kolDir.offset || 0) + 60;
      S.kolDir.expanded = null;
      return loadKolDir();
    case "kexp":
      S.kolDir.expanded = S.kolDir.expanded === k ? null : k;
      return render();
    case "kcopyOne": {
      const [fmtKind, slug] = String(k ?? "").split(":");
      const kol = (S.kolDir.data?.items ?? []).find((x) => x.slug === slug);
      if (!kol) return undefined;
      if (fmtKind === "raw") {
        const addrs = [...(kol.mainWallets ?? []), ...(kol.sideWallets ?? [])].map((w) => w.pubkey);
        return copy(addrs.join("\n"), `Copied ${addrs.length} wallets for ${kol.displayName}`);
      }
      const { json, count } = kolWalletsExport(kol, fmtKind);
      return copy(json, `Copied ${count} ${kol.displayName} wallets for ${fmtKind === "axiom" ? "Axiom" : "Terminal"}`);
    }
    case "kcopy": {
      if (!canExport()) return toast("Pro or Apex required for bulk export");
      const K = S.kolDir;
      return api.exportKolDirectory({
        filters: {
          sort: K.sort || "pnl30d_desc",
          ...(K.platform !== "all" ? { platform: K.platform } : {}),
          ...(K.hasSides ? { hasSideWallets: "true" } : {}),
          ...(K.q.trim() ? { search: K.q.trim() } : {}),
        },
        walletScope: K.hasSides ? "side" : "all",
        format: k,
        maxRows: 500,
      }).then((res) => {
        const items = res?.items ?? [];
        if (!items.length) return toast("No matching KOL wallets to export");
        const payload = k === "axiom"
          ? items.map((it) => ({
              trackedWalletAddress: it.pubkey,
              name: `${it.displayName} ${it.role === "side" ? `[SIDE H${it.hop}]` : "[MAIN]"}`,
              emoji: it.role === "side" ? "🕵️" : "👑",
              alertsOnToast: true,
              alertsOnBubble: true,
              groups: ["snitchx-kols", it.primaryPlatform || "axiom", it.role === "side" ? "kol-side" : "kol-main"],
            }))
          : items.map((it) => ({
              address: it.pubkey,
              label: `${it.displayName} ${it.role === "side" ? `SIDE H${it.hop}` : "MAIN"}`,
              tag: it.role === "side" ? "KOL SIDE" : "KOL",
            }));
        return copy(JSON.stringify(payload, null, 2), `Copied ${items.length} KOL wallets for ${k === "axiom" ? "Axiom" : "Terminal"}`);
      }).catch((err) => toast(err?.message || "Export failed"));
    }
    case "remove": S.account.confirm = k; S.account.error = ""; return render();
    case "removeNo": S.account.confirm = null; return render();
    case "removeYes":
      S.account.removing = k;
      render();
      return api.removeDevice(k).then(
        () => { S.account.confirm = null; S.account.removing = null; toast("Browser removed"); return refreshProfile(); },
        (err) => { S.account.removing = null; S.account.error = errText(err, AUTH_ERRORS); render(); },
      );
    case "signOut": return api.signOut();
    default: return undefined;
  }
});

hud.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target.dataset.form;
  if (form === "send") return sendCode();
  if (form === "password") return loginWithPassword();
  if (form === "pair") return pairWithCode();
  if (form === "scan") {
    const input = document.getElementById("q-mint");
    const mint = mintFromInput(input?.value);
    if (!mint) { S.scan.error = "That doesn't look like a Solana coin address."; render(); return undefined; }
    input.value = "";
    return openMint(mint, "paste", null, [], null, e.isTrusted === true);
  }
  return undefined;
});

hud.addEventListener("input", (e) => {
  const t = e.target;
  if (t.id === "em") { S.auth.email = t.value; return; }
  if (t.id === "pw") { S.auth.password = t.value; return; }
  if (t.id === "inv") { S.auth.invite = t.value; return; }
  if (t.id === "pair") { S.auth.pairCode = t.value; return; }
  if (t.id === "w-prefix") { S.wallets.prefix = t.value; return; }
  if (t.id === "w-emoji") { S.wallets.emoji = t.value; return; }
  if (t.id === "w-q") {
    S.wallets.q = t.value;
    clearTimeout(walletsTimer);
    walletsTimer = setTimeout(loadWallets, 400);
    return;
  }
  if (t.id === "k-q") {
    S.kolDir.q = t.value;
    S.kolDir.offset = 0;
    clearTimeout(kolDirTimer);
    kolDirTimer = setTimeout(loadKolDir, 320);
    return;
  }
  if (t.dataset.otp != null) {
    const i = Number(t.dataset.otp);
    const digits = t.value.replace(/\D/g, "");
    if (digits.length > 1) {
      // A pasted, autofilled or fast-typed code fills the boxes from this one on.
      for (let j = 0; j < digits.length && i + j < 6; j++) S.auth.otp[i + j] = digits[j];
      render();
      hud.querySelector(`[data-otp="${Math.min(5, i + digits.length)}"]`)?.focus();
    } else {
      S.auth.otp[i] = digits;
      t.value = digits;
      if (digits && i < 5) hud.querySelector(`[data-otp="${i + 1}"]`)?.focus();
      const btn = hud.querySelector('[data-act="verify"]');
      if (btn) btn.disabled = !S.auth.otp.every((d) => d);
    }
    if (S.auth.otp.every((d) => d)) verify();
  }
});

hud.addEventListener("paste", (e) => {
  const t = e.target;
  if (t?.id === "em" || t?.id === "pw" || t?.id === "pair" || t?.dataset?.otp != null) {
    const pasted = (e.clipboardData?.getData("text") ?? "").trim();
    if (/^sxh_[A-Za-z0-9_-]{32,64}$/.test(pasted)) {
      e.preventDefault();
      S.auth.step = "email";
      S.auth.password = "";
      S.auth.showPair = true;
      S.auth.pairCode = pasted;
      render();
      pairWithCode(pasted);
      return;
    }
  }
  if (t?.dataset?.otp == null) return;
  const digits = (e.clipboardData?.getData("text") ?? "").replace(/\D/g, "").slice(0, 6);
  if (digits.length < 2) return;
  e.preventDefault();
  S.auth.otp = Array.from({ length: 6 }, (_, j) => digits[j] ?? "");
  render();
  if (S.auth.otp.every((d) => d)) verify();
});

hud.addEventListener("keydown", (e) => {
  const t = e.target;
  if (e.key === "Escape" && !t?.closest?.("input, textarea")) {
    e.preventDefault();
    toParent({ sx: "close" });
    return;
  }
  if (t?.dataset?.otp != null && e.key === "Backspace" && !t.value) {
    const prev = hud.querySelector(`[data-otp="${Number(t.dataset.otp) - 1}"]`);
    if (prev) { e.preventDefault(); prev.focus(); prev.select(); }
  }
  if (e.key === "Escape" && S.mode === "open" && !t.closest?.("input")) setMode("pill");
});

document.addEventListener("visibilitychange", () => {
  if (!S.booted) return;
  if (document.visibilityState === "visible") {
    clearTimeout(hiddenDisconnectTimer);
    hiddenDisconnectTimer = 0;
    if (!live || live.status() === "off") startLive();
  } else if (!hiddenDisconnectTimer) {
    // Release WS slots on backgrounded tabs after 20s so >4 open trading tabs never thrash tab_limit_exceeded;
    // BroadcastChannel keeps background tabs updated while hidden and reconnects instantly on focus.
    hiddenDisconnectTimer = setTimeout(() => {
      hiddenDisconnectTimer = 0;
      if (document.visibilityState !== "visible") {
        stopLive();
        S.live.status = "off";
        render();
      }
    }, HIDDEN_IDLE_DISCONNECT_MS);
  }
  render();
});

/* ------------------------------------------------------------ boot */
(async () => {
  await api.init();
  await loadSettings();
  S.signed = Boolean(api.getSession());
  if (S.settings.startPill) S.mode = "pill";
  api.onSignedOut(() => signedOut());
  api.onSessionChange((on) => (on ? afterSignIn() : signedOut()));
  api.onSharedShelf?.((items) => {
    if (rememberShelfItems(items)) {
      if (S.settings.inlineLabels !== false) toParent({ sx: "inlineShelfWallets", items });
      if (S.screen === "scan") render();
    }
  });
  api.onSharedKols?.((items, meta) => {
    const replace = Boolean(meta?.replace);
    if (rememberKolItems(items, { replace })) {
      if (S.settings.inlineLabels !== false) toParent({ sx: "inlineKolWallets", items, apiBase: api.API_BASE, replace });
      if (S.screen === "scan") render();
    }
  });
  S.booted = true;
  render();
  toParent({ sx: "ready" });
  pushInlineState();
  startLightRefresh();
  if (S.signed) await afterSignIn();
  else startLive();
})();
