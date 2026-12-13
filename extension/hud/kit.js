/*
 * The HUD's vocabulary, formatting helpers, and brand/role marks.
 */
import { I } from "./icons.js";

export { I };

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- Words ---------- */

export const LAUNCHERS = {
  PROXIMA: { label: "Proxima", short: "PRX", bundled: true, brand: "proxima.svg" },
  J7: { label: "J7", short: "J7", bundled: true, brand: "j7.png" },
  BLOCKX: { label: "BlockX", short: "BLX", bundled: true, brand: "blockx.png" },
  RAPIDLAUNCH: { label: "Rapid Launch", short: "RPD", bundled: true, brand: "rapidlaunch.png" },
  UXENTO: { label: "Uxento", short: "UXE", bundled: true, brand: "uxento.png" },
  AXIOM: { label: "Axiom", short: "AXM", bundled: true, brand: "axiom.svg" },
  UNKNOWN_BUNDLER: { label: "Unknown bundler", short: "UNK", bundled: true },
  ORGANIC: { label: "Organic", short: "ORG", bundled: false },
};
export const launcherLabel = (id) => LAUNCHERS[id]?.label ?? "Unknown";

export const VENUES = {
  pumpfun: { label: "pump.fun", brand: "pumpfun.png" },
  letsbonk: { label: "LetsBonk" },
  raydium: { label: "Raydium", brand: "raydium.svg" },
  meteoradbc: { label: "Meteora DBC" },
  bags: { label: "Bags" },
  jupstudio: { label: "Jup Studio" },
  stonkfun: { label: "stonk.fun" },
  usepaid: { label: "UsePaid" },
  surge: { label: "Surge" },
  memefun: { label: "meme.fun" },
  lesgo: { label: "Lesgo" },
  genesis: { label: "Genesis" },
};
export const venueLabel = (id) => VENUES[id]?.label ?? (id ? String(id) : "Unknown venue");

export const COVERAGE = {
  full: { label: "Full coverage", short: "Full" },
  partial: { label: "Partial coverage", short: "Partial" },
  light_only_deferred: { label: "Quick check", short: "Quick" },
  retry_pending: { label: "Re-checking", short: "Re-checking" },
  cold_requires_pro: { label: "Not traced yet", short: "Not traced" },
};

export const CONFIDENCE = {
  HIGH: { label: "High confidence", bars: 3 },
  MEDIUM: { label: "Medium confidence", bars: 2 },
  OBSERVING: { label: "Still observing", bars: 1 },
};
export const confidenceBucket = (score) => (score >= 75 ? "HIGH" : score >= 40 ? "MEDIUM" : "OBSERVING");

export const FLAGS = {
  SNIPER_GUARD_NUKE: { label: "Dumped on buyers", tone: "danger" },
  SPOOF_ATTEMPT: { label: "Spoofed as organic", tone: "danger" },
  DEV_FAKE_EARLY_EXIT: { label: "Fake early exit", tone: "danger" },
  WASH_VOLUME: { label: "Volume bot active", tone: "warn" },
  STAGED_LUT: { label: "Wallets pre-staged", tone: "warn" },
  TEMP_HOLDER_CASCADE: { label: "Throwaway holders", tone: "warn" },
  AGED_FARM_COHORT: { label: "Aged wallets", tone: "warn" },
  SLOW_DRIP_COHORT: { label: "Slow-drip buys", tone: "warn" },
  REPEAT_SYNDICATE: { label: "Repeat cluster", tone: "warn" },
  DEV_BLOCK0_CLEANUP: { label: "Block-0 cleanup", tone: "warn" },
  VOLUME_ESCALATED: { label: "Volume spike", tone: "info" },
  MAYHEM_MODE: { label: "Mayhem mode", tone: "info" },
  HISTORY_TRUNCATED: { label: "Partial history", tone: "info" },
  AXIOM_LAUNCH: { label: "Launched via Axiom", tone: "info" },
  UXENTO_LAUNCH: { label: "Launched via Uxento", tone: "info" },
  J7_LAUNCH: { label: "Launched via J7", tone: "info" },
  BLOCKX_LAUNCH: { label: "Launched via BlockX", tone: "info" },
  PROXIMA_LAUNCH: { label: "Launched via Proxima", tone: "info" },
  RAPIDLAUNCH_LAUNCH: { label: "Launched via Rapid Launch", tone: "info" },
  ETCH_LAUNCH: { label: "Launched via Etch", tone: "info" },
};

export const LAUNCH_PLATFORM_FLAGS = {
  AXIOM_LAUNCH: { flag: "AXIOM_LAUNCH", label: "Axiom", short: "AXM", brand: "axiom.svg" },
  UXENTO_LAUNCH: { flag: "UXENTO_LAUNCH", label: "Uxento", short: "UXE", brand: "uxento.png" },
  J7_LAUNCH: { flag: "J7_LAUNCH", label: "J7", short: "J7", brand: "j7.png" },
  BLOCKX_LAUNCH: { flag: "BLOCKX_LAUNCH", label: "BlockX", short: "BLX", brand: "blockx.png" },
  PROXIMA_LAUNCH: { flag: "PROXIMA_LAUNCH", label: "Proxima", short: "PRX", brand: "proxima.svg" },
  RAPIDLAUNCH_LAUNCH: { flag: "RAPIDLAUNCH_LAUNCH", label: "Rapid Launch", short: "RPD", brand: "rapidlaunch.png" },
  ETCH_LAUNCH: { flag: "ETCH_LAUNCH", label: "Etch", short: "ETCH", brand: null },
};

export const LAUNCH_PLATFORM_FLAG_ORDER = [
  "ETCH_LAUNCH",
  "AXIOM_LAUNCH",
  "UXENTO_LAUNCH",
  "J7_LAUNCH",
  "BLOCKX_LAUNCH",
  "PROXIMA_LAUNCH",
  "RAPIDLAUNCH_LAUNCH",
];

/** Returns platform metadata when a verdict carries a create-platform flag (especially Organic solo launches). */
export function resolveLaunchPlatform(v) {
  const fs = Array.isArray(v?.flags) ? v.flags : [];
  for (const flag of LAUNCH_PLATFORM_FLAG_ORDER) {
    if (fs.includes(flag)) return LAUNCH_PLATFORM_FLAGS[flag];
  }
  return null;
}

/** CoarseWalletReason → role; a wallet's role is its first reason in ROLE_ORDER. */
export const ROLES = {
  "[CREATOR]": { label: "Creator", short: "Dev", color: "--role-creator", folder: "dev" },
  "[FEE_PAYER]": { label: "Fee payer", short: "Payer", color: "--role-funded" },
  "[BIRTH_BUNDLE]": { label: "Bundle buyer", short: "Bundle", color: "--role-bundle", folder: "bundle" },
  "[LUT_CANDIDATE]": { label: "Pre-staged", short: "Staged", color: "--role-bundle" },
  "[RELAY]": { label: "Relay", short: "Relay", color: "--role-relay" },
  "[FUNDED_COHORT]": { label: "Shared funding", short: "Funding", color: "--role-funded" },
  "[AGED_COHORT]": { label: "Aged cohort", short: "Aged", color: "--role-aged" },
  "[EXIT_CONSOLIDATION]": { label: "Exit wallet", short: "Exit", color: "--role-exit" },
};
export const ROLE_ORDER = ["[CREATOR]", "[EXIT_CONSOLIDATION]", "[BIRTH_BUNDLE]", "[LUT_CANDIDATE]", "[FEE_PAYER]", "[RELAY]", "[FUNDED_COHORT]", "[AGED_COHORT]"];
export const primaryReason = (w) => ROLE_ORDER.find((r) => w.coarseReasons?.includes(r)) ?? w.coarseReasons?.[0] ?? "[RELAY]";
export const WALLET_FOLDERS = {
  dev: { label: "Dev wallet", color: "--role-creator" },
  bundle: { label: "Bundle holders", color: "--role-bundle" },
  outside: { label: "Relays & funding", color: "--role-relay" },
  // Outside wallets that bought the moment the coin launched. Not the launch team: its own folder,
  // deliberately absent from WALLET_GROUP_ORDER so no insider wallet is ever grouped here.
  snipers: { label: "Snipers", color: "--role-sniper", hint: "Outside wallets that bought the moment the coin launched. We found no link between them and the launch team, so they are not counted with the insiders." },
};
export const WALLET_GROUP_ORDER = ["dev", "bundle", "outside"];
export function walletGroup(w) {
  if (w?.walletStage) {
    if (w.walletStage === "creator") return "dev";
    if (w.walletStage === "final_holder") return "bundle";
    return "outside";
  }
  const r = primaryReason(w);
  if (r === "[CREATOR]") return "dev";
  if (r === "[BIRTH_BUNDLE]" || r === "[LUT_CANDIDATE]") return "bundle";
  if (r === "[AGED_COHORT]" && (w?.boughtBps ?? 0) > 0) return "bundle";
  return "outside";
}
/* ---------- Whose balance wins: ours (read from chain) or the trading page's ---------- */

const bpsOrNull = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10_000 ? v : null);
const clampBps = (v) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.max(0, Math.min(10_000, n)) : 0;
};

/**
 * True while the backend exit watch is still reading this coin's wallet balances from chain.
 * During that window `wallet.remainingBps` is a fresh on-chain read; afterwards it is a frozen snapshot.
 */
export function chainBalancesLive(full, mint, now = Date.now()) {
  if (!full || !mint || full.mint !== mint || full.watchActive !== true) return false;
  return full.watchUntilMs == null || full.watchUntilMs > now;
}

/**
 * Resolves what a wallet holds. `pageH` is the figure scraped off the trading page for this wallet (or null).
 * While our watch is live the chain read is the answer and the page cannot override it: scraped rows are
 * never expired, so a wallet that left the page's holder list keeps its last non-zero figure forever.
 * Once the watch is over our number is frozen, so the page's balance fills in.
 * `pageHoldingSol` is the page's SOL value for the bag, returned only when the page is valuing the same
 * balance we show; otherwise the caller prices `remBps` at the current market cap.
 */
/** How long a chain read of a sniper's balance stays "ours" before the page's own figure fills in again. */
export const SNIPER_BALANCE_FRESH_MS = 60_000;

/**
 * Insider balances are re-read for the whole exit watch. Sniper balances are only re-read while the coin
 * is on someone's watch list, so each row says when it was last read; without a recent read our figure
 * is the scan-time snapshot and must not overrule the page.
 */
export function sniperBalanceLive(full, sniper, mint, now = Date.now()) {
  if (!chainBalancesLive(full, mint, now)) return false;
  const at = sniper?.balanceReadAtMs;
  return typeof at === "number" && Number.isFinite(at) && now - at < SNIPER_BALANCE_FRESH_MS;
}

/** Whether our own balance for this roster row is current enough to win over the trading page's. */
export function holdingIsLive(full, w, mint, now = Date.now()) {
  return w?.sniper ? sniperBalanceLive(full, w, mint, now) : chainBalancesLive(full, mint, now);
}

/** The scan's sniper list as roster rows (same fields the wallet rows use), biggest buy first. */
export function sniperRows(full) {
  const list = Array.isArray(full?.snipers) ? full.snipers : [];
  if (!list.length) return [];
  const insiders = new Set((Array.isArray(full?.wallets) ? full.wallets : []).map((w) => w?.pubkey));
  const seen = new Set();
  const rows = [];
  for (const sn of list) {
    const pubkey = sn?.pubkey;
    if (typeof pubkey !== "string" || !pubkey || insiders.has(pubkey) || seen.has(pubkey)) continue;
    seen.add(pubkey);
    rows.push({
      pubkey,
      sniper: true,
      boughtBps: clampBps(sn.boughtBps),
      remainingBps: clampBps(sn.remainingBps),
      boughtTokensRaw: sn.boughtTokensRaw ?? null,
      boughtSolLamports: sn.boughtSolLamports ?? null,
      soldSolLamports: sn.soldSolLamports ?? null,
      balanceReadAtMs: typeof sn.balanceReadAtMs === "number" ? sn.balanceReadAtMs : null,
    });
  }
  return rows.sort((a, b) => b.boughtBps - a.boughtBps || (a.pubkey < b.pubkey ? -1 : 1));
}

export function walletHolding(w, pageH, chainLive) {
  const chainRem = clampBps(w?.remainingBps);
  const pageRem = bpsOrNull(pageH?.remainingBps);
  const usePage = !chainLive && pageRem !== null;
  const remBps = usePage ? pageRem : chainRem;
  const boughtBps = Math.max(clampBps(w?.boughtBps), remBps);
  const pageSol = typeof pageH?.holdingSol === "number" && Number.isFinite(pageH.holdingSol) && pageH.holdingSol >= 0 ? pageH.holdingSol : null;
  const pageAgrees = !chainLive || (pageRem !== null && Math.abs(pageRem - remBps) <= Math.max(5, remBps * 0.05));
  return { remBps, boughtBps, pageHoldingSol: pageAgrees ? pageSol : null, source: usePage ? "page" : "chain" };
}

export function walletRole(w) {
  if (w?.roles?.includes("VOLUME_BOT_CHURNER")) {
    return w?.walletStage === "final_holder"
      ? { label: "Bundle · Vol bot", short: "Vol", color: "--role-exit", folder: "bundle" }
      : { label: "Volume bot", short: "Vol", color: "--role-exit", folder: "outside" };
  }
  if (w?.walletStage === "creator") return { label: "Creator", short: "Dev", color: "--role-creator", folder: "dev" };
  if (w?.walletStage === "final_holder") {
    const aged = w.roles?.includes("HUSHXIMA_AGED_WALLET") || w.coarseReasons?.includes("[AGED_COHORT]");
    return aged
      ? { label: "Aged bundle", short: "Aged", color: "--role-aged", folder: "bundle" }
      : { label: "Bundle holder", short: "Bundle", color: "--role-bundle", folder: "bundle" };
  }
  if (w?.walletStage === "backmev_relay") return { label: "BackMEV relay", short: "BackMEV", color: "--role-relay" };
  if (w?.walletStage === "cleanup_front") return { label: "Cleanup leg", short: "Cleanup", color: "--role-relay" };
  if (w?.roles?.includes("CREATOR_FEE_RECIPIENT")) return { label: "Creator-fee wallet", short: "Fee", color: "--role-funded" };
  if (w?.roles?.includes("RELAY_SUPPORT_SIGNER")) return { label: "Relay co-signer", short: "Signer", color: "--role-relay" };
  return ROLES[primaryReason(w)] ?? ROLES["[RELAY]"];
}

export function isMarketplaceWallet(w, shelfItem = null) {
  return Boolean(
    shelfItem
    || w?.roles?.includes("HUSHXIMA_AGED_WALLET")
    || w?.roles?.includes("HUSHER_SPLIT_FUNDED_WALLET")
    || w?.coarseReasons?.includes("[AGED_COHORT]"),
  );
}
export function marketplaceRoleInfo(launcherId, shelfItem = null) {
  const L = launcherId ? LAUNCHERS[launcherId] : null;
  if (L?.bundled && launcherId !== "UNKNOWN_BUNDLER") {
    return { label: `${L.label} · Marketplace wallet`, brand: L.brand || null, color: "--role-aged" };
  }
  const srcKey = String(shelfItem?.fundingSource ?? "").toLowerCase();
  if (SOURCES[srcKey]) {
    return { label: `${SOURCES[srcKey]} · Marketplace wallet`, brand: SOURCE_BRAND[srcKey] || null, color: "--role-aged" };
  }
  return { label: "Marketplace wallet", brand: L?.brand || null, color: "--role-aged" };
}

/** Wallet funding sources (exchanges with a mark). */
export const SOURCES = { binance: "Binance", bybit: "Bybit", coinbase: "Coinbase", kucoin: "KuCoin", gate: "Gate" };
export const SOURCE_BRAND = { binance: "binance.png", bybit: "bybit.png", coinbase: "coinbase.png", kucoin: "kucoin.svg", gate: "gate.svg" };
export const sourceLabel = (s) => SOURCES[String(s ?? "").toLowerCase()] ?? (s && s !== "unknown" ? s.charAt(0).toUpperCase() + s.slice(1) : "Direct");
export const tierShort = (t) => { const m = /^tier\s*(\d+)$/i.exec(String(t ?? "")); return m ? `T${m[1]}` : "T0"; };
export const WALLET_STATE = { ready: "On shelf", acquired: "Picked up", launched: "Launched" };

/* ---------- Numbers and time ---------- */

/** basis points → "24.2" (no % sign) */
export const pctOf = (bps, digits = 1) => (Number(bps ?? 0) / 100).toFixed(digits);
export const fmtSol = (v) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return "—";
  if (v === 0) return "0.00";
  if (v >= 100) return v.toFixed(1);
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(2);
};
export function fmtMcap(usdVal, solVal = null) {
  if (typeof usdVal === "number" && Number.isFinite(usdVal) && usdVal > 0) {
    if (usdVal >= 1e9) return `$${(usdVal / 1e9).toFixed(2)}B`;
    if (usdVal >= 1e7) return `$${(usdVal / 1e6).toFixed(1)}M`;
    if (usdVal >= 1e6) return `$${(usdVal / 1e6).toFixed(2)}M`;
    if (usdVal >= 1e5) return `$${Math.round(usdVal / 1e3)}K`;
    if (usdVal >= 1e3) return `$${(usdVal / 1e3).toFixed(1)}K`;
    return `$${Math.round(usdVal)}`;
  }
  if (typeof solVal === "number" && Number.isFinite(solVal) && solVal > 0) {
    if (solVal >= 1000) return `${(solVal / 1000).toFixed(1)}K SOL`;
    if (solVal >= 100) return `${Math.round(solVal)} SOL`;
    return `${solVal.toFixed(1)} SOL`;
  }
  return null;
}
/** Estimates launch-curve SOL spent for `totalBps` on standard 1B Solana launchpad curves (V_sol=30, V_bps=10730). */
export const estLaunchSolForBps = (totalBps) => {
  const b = Math.max(0, Math.min(9_900, Number(totalBps ?? 0)));
  if (b <= 0) return 0;
  return (30 * b) / Math.max(830, 10_730 - b);
};
export function exactWalletBoughtBps(w) {
  const raw = w?.boughtTokensRaw;
  if (raw != null && raw !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.min(9_900, n / 1e11);
  }
  return Math.max(0, Math.min(9_900, Number(w?.boughtBps ?? 0)));
}
export function curveCostBetweenBps(b0, b1) {
  const a = Math.max(0, Math.min(9_900, Number(b0 ?? 0)));
  const b = Math.max(a, Math.min(9_900, Number(b1 ?? 0)));
  if (b <= a) return 0;
  return (30 * 10_730) / Math.max(830, 10_730 - b) - (30 * 10_730) / Math.max(830, 10_730 - a);
}
export function computeSequentialBuySolMap(wallets) {
  const list = Array.isArray(wallets) ? wallets : [];
  const devs = [];
  const bundles = [];
  const outside = [];
  for (const w of list) {
    const g = walletGroup(w);
    if (g === "dev") devs.push(w);
    else if (g === "bundle") bundles.push(w);
    else outside.push(w);
  }
  bundles.sort((a, b) => exactWalletBoughtBps(b) - exactWalletBoughtBps(a) || String(a.pubkey ?? "").localeCompare(String(b.pubkey ?? "")));
  const byPubkey = new Map();
  let cursor = 0;
  for (const w of devs) {
    const bps = exactWalletBoughtBps(w);
    if (bps > 0) {
      byPubkey.set(w.pubkey, curveCostBetweenBps(cursor, cursor + bps));
      cursor = Math.min(9_900, cursor + bps);
    }
  }
  const devEndCursor = cursor;
  for (const w of bundles) {
    const bps = exactWalletBoughtBps(w);
    if (bps > 0) {
      byPubkey.set(w.pubkey, curveCostBetweenBps(cursor, cursor + bps));
      cursor = Math.min(9_900, cursor + bps);
    }
  }
  for (const w of outside) {
    const bps = exactWalletBoughtBps(w);
    if (bps > 0) {
      byPubkey.set(w.pubkey, curveCostBetweenBps(devEndCursor, Math.min(9_900, devEndCursor + bps)));
    }
  }
  return {
    byPubkey,
    primaryBoughtSol: cursor > 0 ? curveCostBetweenBps(0, cursor) : 0,
    primaryBoughtBps: Math.round(cursor),
  };
}
export const short = (a, head = 4, tail = 4) => (a && a.length > head + tail + 1 ? `${a.slice(0, head)}…${a.slice(-tail)}` : a ?? "");
export const num = (v) => Number(v ?? 0).toLocaleString("en-US");
export const ageShort = (ms, now = Date.now()) => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};
export const countdown = (ms) => {
  const t = Math.max(0, Math.ceil(ms / 1000));
  if (t >= 3600) return `${Math.floor(t / 3600)}h ${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}m`;
  if (t >= 60) return `${Math.floor(t / 60)}m ${String(t % 60).padStart(2, "0")}s`;
  return `${t}s`;
};
export const clock = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };

/** The mint inside pasted text (a bare address or a launchpad / terminal link), or null. */
export const mintFromInput = (input) => String(input ?? "").match(/[1-9A-HJ-NP-Za-km-z]{32,44}/)?.[0] ?? null;

/* ---------- Marks ---------- */

const XPATH = "M6.4 2.2 C8.1 1.0 10.4 1.3 11.7 3.0 L18.0 10.6 L24.3 3.0 C25.6 1.3 27.9 1.0 29.6 2.2 C31.4 3.5 31.7 5.9 30.4 7.6 L23.5 15.0 L30.4 22.4 C31.7 24.1 31.4 26.5 29.6 27.8 C27.9 29.0 25.6 28.7 24.3 27.0 L18.0 19.4 L11.7 27.0 C10.4 28.7 8.1 29.0 6.4 27.8 C4.6 26.5 4.3 24.1 5.6 22.4 L12.5 15.0 L5.6 7.6 C4.3 5.9 4.6 3.5 6.4 2.2 Z M18.0 11.2 A3.8 3.8 0 1 0 18.0 18.8 A3.8 3.8 0 1 0 18.0 11.2 Z";
export const XM = (cls = "xmark") => `<svg class="${cls}" viewBox="0 0 36 30" fill-rule="evenodd" aria-hidden="true"><path d="${XPATH}"/></svg>`;
export const WM = () => `<span class="wm" aria-label="snitchx">snitch${XM("")}</span>`;

export const bm = (file, px = 14) => (file ? `<img class="bm" src="brands/${file}" width="${px}" height="${px}" alt="" aria-hidden="true" draggable="false" />` : "");
export const solMark = (px = 11) => `<img class="bm sol-ic" src="brands/sol.svg" width="${px}" height="${px}" alt="SOL" aria-hidden="true" draggable="false" />`;
export const mono = (t, px = 14, cls = "") => `<span class="mk ${cls}" style="--s:${px}px" aria-hidden="true">${t}</span>`;
export const launcherMark = (id, px = 14) =>
  id === "ORGANIC" ? mono(I("leaf"), px, "org") : bm(LAUNCHERS[id]?.brand, px) || mono("?", px);
export const venueMark = (id, px = 14) => bm(VENUES[id]?.brand, px) || mono(venueLabel(id).replace(/[^A-Za-z]/g, "").slice(0, 1).toUpperCase() || "?", px);
export const termMark = (t, px = 14) => (t === "Axiom" ? bm("axiom.svg", px) : bm("terminal.svg", px));
export const sourceMark = (s, px = 14) => bm(SOURCE_BRAND[String(s ?? "").toLowerCase()], px) || mono(sourceLabel(s).slice(0, 1), px);

const WALLET_FLAP = "M4.5 3.2H14.5A1.3 1.3 0 0 1 15.8 4.5V5.2H3.2V4.5A1.3 1.3 0 0 1 4.5 3.2Z";
const WALLET_BODY = "M4.6 6.5H15.4A2.2 2.2 0 0 1 17.6 8.7V14.6A2.2 2.2 0 0 1 15.4 16.8H4.6A2.2 2.2 0 0 1 2.4 14.6V8.7A2.2 2.2 0 0 1 4.6 6.5ZM17.8 9.3H14.15A2.35 2.35 0 0 0 14.15 14H17.8ZM15.3 11.65A1.15 1.15 0 1 0 13 11.65A1.15 1.15 0 1 0 15.3 11.65Z";
/** Flat solid wallet icon tinted to a role/group CSS token. */
export function walletMark(color = "--role-bundle") {
  return `<svg class="wmk" style="--c:var(${color})" viewBox="0 0 20 20" aria-hidden="true"><path d="${WALLET_FLAP}"/><path d="${WALLET_BODY}" fill-rule="evenodd"/></svg>`;
}
export function folderMark(kind, color) {
  const k = WALLET_FOLDERS[kind] ? kind : "bundle";
  return walletMark(color ?? WALLET_FOLDERS[k].color);
}
export function roleMark(role) {
  return walletMark(role?.color ?? "--role-relay");
}
export const roleEl = (role, label = role.label) => `<span class="role">${roleMark(role)}<span class="role-t">${esc(label)}</span></span>`;

export const sig = (l) => `<span class="sig l${l}" aria-hidden="true"><i></i><i></i><i></i></span>`;
export const meter = (v, max, cls = "") => `<span class="meter ${cls}"><i style="width:${max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)).toFixed(1) : 0}%"></i></span>`;
