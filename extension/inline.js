/*
 * Inline coin and wallet labeling engine for Axiom Unified (axiom.trade) and
 * Terminal (trade.padre.gg). Runs in the ISOLATED content script world before
 * content.js; never makes direct API/WS calls (all data flows through the
 * extension HUD iframe via content.js callbacks).
 */
(() => {
  if (globalThis.__snitchxCreateInline) return;

  const SX_DEV_SIM = false; /*__SX_DEV_SIM__*/
  const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const MAX_LIGHT_CACHE = 600;
  const MAX_SHELF_CACHE = 600;
  const MAX_KOL_CACHE = 2_500;
  const MAX_QUERIED_MODAL = 256;
  const MAX_QUERIED_INLINE_WALLETS = 1_200;
  const MAX_RECENT_DUMPS = 24;
  const LIGHT_TTL_KNOWN_MS = 20_000;
  const LIGHT_TTL_UNKNOWN_MS = 1_500;
  const LIGHT_TTL_PENDING_MS = 1_500;
  const LIGHT_TTL_PARTIAL_MS = 2_000;
  const LIGHT_TTL_NON_LP_MS = 60_000;
  const MAX_REPOLL_ATTEMPTS = 10;
  const REPOLL_MIN_DELAY_MS = 250;
  const INFLIGHT_TIMEOUT_MS = 15_000;
  const BATCH_DEBOUNCE_MS = 24;
  const BATCH_CHUNK_SIZE = 50;
  const WALLET_LOOKUP_DEBOUNCE_MS = 60;
  const WALLET_LOOKUP_CHUNK_SIZE = 100;
  const INLINE_LOOKUP_MAX_PER_MIN = 200;
  const INLINE_LOOKUP_WINDOW_MS = 60_000;
  const MODAL_LOOKUP_MAX_PER_MIN = 6;
  const MODAL_LOOKUP_WINDOW_MS = 60_000;
  const MAX_LIVE_MARKET_BYTES = 131_072;
  const SCAN_THROTTLE_MS = 32;
  const STYLE_ID = "snitchx-inline-style";

  const LAUNCHERS = {
    PROXIMA: { label: "Proxima", short: "PRX", bundled: true, brand: "proxima.svg" },
    J7: { label: "J7", short: "J7", bundled: true, brand: "j7.png" },
    BLOCKX: { label: "BlockX", short: "BLX", bundled: true, brand: "blockx.png" },
    RAPIDLAUNCH: { label: "Rapid", short: "RPD", bundled: true, brand: "rapidlaunch.png" },
    UXENTO: { label: "Uxento", short: "UXE", bundled: true, brand: "uxento.png" },
    AXIOM: { label: "Axiom", short: "AXM", bundled: true, brand: "axiom.svg" },
    UNKNOWN_BUNDLER: { label: "Bundled", short: "BND", bundled: true },
    ORGANIC: { label: "Organic", short: "ORG", bundled: false },
  };

  const DANGER_FLAGS = new Set(["SNIPER_GUARD_NUKE", "SPOOF_ATTEMPT", "DEV_FAKE_EARLY_EXIT"]);
  const WARN_FLAGS = new Set(["WASH_VOLUME", "STAGED_LUT", "TEMP_HOLDER_CASCADE", "AGED_FARM_COHORT", "SLOW_DRIP_COHORT", "REPEAT_SYNDICATE", "DEV_BLOCK0_CLEANUP"]);
  const FLAG_LABELS = {
    SNIPER_GUARD_NUKE: "Dumped on buyers",
    SPOOF_ATTEMPT: "Spoofed as organic",
    DEV_FAKE_EARLY_EXIT: "Fake early exit",
    WASH_VOLUME: "Volume bot",
    STAGED_LUT: "Pre-staged wallets",
    TEMP_HOLDER_CASCADE: "Throwaway holders",
    AGED_FARM_COHORT: "Aged wallets",
    SLOW_DRIP_COHORT: "Slow-drip buys",
    REPEAT_SYNDICATE: "Repeat cluster",
    DEV_BLOCK0_CLEANUP: "Block-0 cleanup",
    VOLUME_ESCALATED: "Volume spike",
    MAYHEM_MODE: "Mayhem mode",
    AXIOM_LAUNCH: "Via Axiom",
    UXENTO_LAUNCH: "Via Uxento",
    J7_LAUNCH: "Via J7",
    BLOCKX_LAUNCH: "Via BlockX",
    PROXIMA_LAUNCH: "Via Proxima",
    RAPIDLAUNCH_LAUNCH: "Via Rapid Launch",
    ETCH_LAUNCH: "Via Etch",
  };

  const LAUNCH_PLATFORM_FLAGS = {
    ETCH_LAUNCH: { flag: "ETCH_LAUNCH", label: "Etch", short: "ETCH", brand: null },
    AXIOM_LAUNCH: { flag: "AXIOM_LAUNCH", label: "Axiom", short: "AXM", brand: "axiom.svg" },
    UXENTO_LAUNCH: { flag: "UXENTO_LAUNCH", label: "Uxento", short: "UXE", brand: "uxento.png" },
    J7_LAUNCH: { flag: "J7_LAUNCH", label: "J7", short: "J7", brand: "j7.png" },
    BLOCKX_LAUNCH: { flag: "BLOCKX_LAUNCH", label: "BlockX", short: "BLX", brand: "blockx.png" },
    PROXIMA_LAUNCH: { flag: "PROXIMA_LAUNCH", label: "Proxima", short: "PRX", brand: "proxima.svg" },
    RAPIDLAUNCH_LAUNCH: { flag: "RAPIDLAUNCH_LAUNCH", label: "Rapid", short: "RPD", brand: "rapidlaunch.png" },
  };
  const LAUNCH_PLATFORM_FLAG_ORDER = [
    "ETCH_LAUNCH",
    "AXIOM_LAUNCH",
    "UXENTO_LAUNCH",
    "J7_LAUNCH",
    "BLOCKX_LAUNCH",
    "PROXIMA_LAUNCH",
    "RAPIDLAUNCH_LAUNCH",
  ];
  function resolveLaunchPlatform(verdict) {
    const fs = Array.isArray(verdict?.flags) ? verdict.flags : [];
    for (const f of LAUNCH_PLATFORM_FLAG_ORDER) {
      if (fs.includes(f)) return LAUNCH_PLATFORM_FLAGS[f];
    }
    return null;
  }

  const ROLE_ORDER = [
    "[CREATOR]",
    "[EXIT_CONSOLIDATION]",
    "[BIRTH_BUNDLE]",
    "[LUT_CANDIDATE]",
    "[AGED_COHORT]",
    "[FEE_PAYER]",
    "[FUNDED_COHORT]",
    "[RELAY]",
  ];

  const ROLE_MAP = {
    "[CREATOR]": { label: "Creator", compact: "DEV", tone: "creator" },
    "[EXIT_CONSOLIDATION]": { label: "Exit", compact: "EXIT", tone: "exit" },
    "[BIRTH_BUNDLE]": { label: "Bundle", compact: "BND", tone: "bundle" },
    "[LUT_CANDIDATE]": { label: "Staged", compact: "STG", tone: "bundle" },
    "[AGED_COHORT]": { label: "Aged", compact: "AGED", tone: "aged" },
    "[FEE_PAYER]": { label: "Payer", compact: "PAY", tone: "funded" },
    "[FUNDED_COHORT]": { label: "Funded", compact: "FND", tone: "funded" },
    "[RELAY]": { label: "Relay", compact: "RLY", tone: "relay" },
  };

  const SOURCES = { binance: "Binance", bybit: "Bybit", coinbase: "Coinbase", kucoin: "KuCoin", gate: "Gate" };
  const SOURCE_BRANDS = {
    binance: "binance.png",
    bybit: "bybit.png",
    coinbase: "coinbase.png",
    kucoin: "kucoin.svg",
    gate: "gate.svg",
  };
  const MAX_REAL_REPEAT = 500;
  const SVG_NS = "http://www.w3.org/2000/svg";

  // Native terminal-style 16x16 vector role glyphs (matching Axiom / Terminal iconography)
  const ROLE_GLYPHS = {
    // 3-node bundle cluster (top circle + 2 bottom circles)
    bundle: [
      ["circle", { cx: "8", cy: "4.4", r: "2.35", fill: "none", stroke: "currentColor", "stroke-width": "1.5" }],
      ["circle", { cx: "4.3", cy: "11.3", r: "2.35", fill: "none", stroke: "currentColor", "stroke-width": "1.5" }],
      ["circle", { cx: "11.7", cy: "11.3", r: "2.35", fill: "none", stroke: "currentColor", "stroke-width": "1.5" }],
    ],
    // Fresh / aged wallet user + spark
    aged: [
      ["circle", { cx: "6.4", cy: "5.2", r: "2.4", fill: "none", stroke: "currentColor", "stroke-width": "1.5" }],
      ["path", { d: "M2.3 13.5c.7-2.2 2.2-3.3 4.1-3.3s3.4 1.1 4.1 3.3", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" }],
      ["path", { d: "M12.5 2.4v3.4M10.8 4.1h3.4", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" }],
    ],
    // Creator / Dev crown
    creator: [
      ["path", { d: "M2.4 12.2 3.5 5.4l4.5 3.1 4.5-3.1 1.1 6.8z", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linejoin": "round" }],
      ["path", { d: "M3 13.8h10", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" }],
    ],
    // Relay / Funding split link
    relay: [
      ["path", { d: "M3 8h10M9.8 4.6 13.2 8l-3.4 3.4", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }],
    ],
    // Marketplace shopping bag glyph
    bag: [
      ["path", { d: "M3.6 5.8h8.8l-.7 7.4a1.2 1.2 0 0 1-1.2 1.1H5.5a1.2 1.2 0 0 1-1.2-1.1z", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linejoin": "round" }],
      ["path", { d: "M5.8 5.8V4.6a2.2 2.2 0 0 1 4.4 0v1.2", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" }],
    ],
    // Launch sniper (crosshair): an outside wallet that bought the moment the coin launched
    sniper: [
      ["circle", { cx: "8", cy: "8", r: "4.4", fill: "none", stroke: "currentColor", "stroke-width": "1.5" }],
      ["path", { d: "M8 1.4v3.2M8 11.4v3.2M1.4 8h3.2M11.4 8h3.2", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" }],
    ],
    // Exited / Sold out indicator (slash across circle)
    exit: [
      ["circle", { cx: "8", cy: "8", r: "5.5", fill: "none", stroke: "currentColor", "stroke-width": "1.5" }],
      ["path", { d: "M4.5 11.5 11.5 4.5", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" }],
    ],
  };

  const INLINE_CSS = `
    :root {
      --sx-il-bg: #10141f;
      --sx-il-bg-h: #171d2d;
      --sx-il-line: rgba(148, 163, 184, 0.24);
      --sx-il-line-h: rgba(148, 163, 184, 0.44);
      --sx-il-ink: #f1f5f9;
      --sx-il-ink2: rgba(203, 213, 225, 0.8);
      --sx-il-muted: rgba(148, 163, 184, 0.72);
      --sx-il-hold: #36d399;
      --sx-il-hold-bg: rgba(54, 211, 153, 0.12);
      --sx-il-hold-line: rgba(54, 211, 153, 0.36);
      --sx-il-bundle: #5b8cff;
      --sx-il-bundle-bg: rgba(91, 140, 255, 0.14);
      --sx-il-bundle-line: rgba(91, 140, 255, 0.42);
      --sx-il-aged: #38bdf8;
      --sx-il-aged-bg: rgba(56, 189, 248, 0.12);
      --sx-il-aged-line: rgba(56, 189, 248, 0.38);
      --sx-il-sold: #ff5c6c;
      --sx-il-sold-bg: rgba(255, 92, 108, 0.14);
      --sx-il-sold-line: rgba(255, 92, 108, 0.48);
      --sx-il-amber: #f5a524;
      --sx-il-kol-side: #f59e0b;
      --sx-il-kol-side-bg: rgba(245, 158, 11, 0.16);
      --sx-il-kol-side-line: rgba(245, 158, 11, 0.52);
      --sx-il-kol-main: #a78bfa;
      --sx-il-kol-main-bg: rgba(167, 139, 250, 0.15);
      --sx-il-kol-main-line: rgba(167, 139, 250, 0.48);
      --sx-il-creator: #e2e8f0;
      --sx-il-relay: #94a3b8;
      --sx-il-sniper: #ee8fcf;
    }
    .sx-il-pill, .sx-il-header, .sx-il-wtag, .sx-il-wpair, .sx-il-ibox, .sx-il-wchip, .sx-il-chart-chip {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      flex: 0 0 auto;
      font-family: "IBM Plex Sans", system-ui, -apple-system, sans-serif;
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.01em;
      white-space: nowrap;
      line-height: 1;
      vertical-align: middle;
      user-select: none;
      text-decoration: none;
    }
    .sx-il-pill {
      height: 22px;
      padding: 0 6px;
      gap: 4px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 500;
      color: var(--sx-il-ink);
      background: var(--sx-il-bg);
      border: 1px solid var(--sx-il-bundle-line);
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .sx-il-pill:hover { background: var(--sx-il-bg-h); border-color: var(--sx-il-line-h); }
    .sx-il-pill:focus-visible, .sx-il-header:focus-visible, .sx-il-chart-chip:focus-visible {
      outline: 1px solid var(--sx-il-bundle);
      outline-offset: 1px;
    }
    .sx-il-pill.is-sm { height: 18px; padding: 0 5px; border-radius: 3px; font-size: 10px; gap: 3px; }
    .sx-il-pill.is-pulse { height: 19px; padding: 0 5px; border-radius: 4px; font-size: 10.5px; gap: 3px; }
    .sx-il-pill.is-organic, .sx-il-header.is-organic {
      background: var(--sx-il-bg);
      border-color: var(--sx-il-line);
      color: var(--sx-il-ink2);
    }
    .sx-il-pill.is-danger {
      background: var(--sx-il-bg);
      border-color: var(--sx-il-sold-line);
      color: var(--sx-il-sold);
    }
    .sx-il-pill.is-warn { border-color: var(--sx-il-amber); }
    .sx-il-header {
      height: 24px;
      padding: 0 8px;
      gap: 6px;
      border-radius: 4px;
      font-size: 11.5px;
      font-weight: 500;
      color: var(--sx-il-ink);
      background: var(--sx-il-bg);
      border: 1px solid var(--sx-il-line);
      cursor: pointer;
      flex-shrink: 0;
    }
    .sx-il-header:hover { background: var(--sx-il-bg-h); border-color: var(--sx-il-line-h); }
    .sx-il-header.is-holding { border-color: rgba(54, 211, 153, 0.28); }
    .sx-il-header.is-exited, .sx-il-header.is-danger { border-color: rgba(255, 92, 108, 0.34); }
    .sx-il-sdot { width: 5px; height: 5px; border-radius: 50%; flex: none; background: var(--sx-il-muted); }
    .sx-il-sdot.is-hold { background: var(--sx-il-hold); }
    .sx-il-sdot.is-sold { background: var(--sx-il-sold); }
    .sx-il-header .sx-il-sub { color: var(--sx-il-ink2); font-weight: 400; display: inline-flex; align-items: center; gap: 3px; }
    .sx-il-header .sx-il-sub.is-hold { color: var(--sx-il-hold); font-weight: 500; }
    .sx-il-header .sx-il-sub.is-sold { color: var(--sx-il-sold); font-weight: 500; }
    .sx-il-header .sx-il-cta { color: var(--sx-il-bundle); font-weight: 600; }
    .sx-il-wpair {
      gap: 3px;
      margin-left: 4px;
      flex-shrink: 0;
    }
    .sx-il-wpair.is-compact { margin-left: 2px; gap: 2px; }
    .sx-il-wpair.is-compact .sx-il-ibox { width: 16px; height: 16px; }
    .sx-il-wpair.is-ax-compact { margin-left: 0; gap: 2px; order: 99; }
    .sx-il-wpair.is-ax-compact .sx-il-ibox { width: 15px; height: 15px; }
    .sx-il-wpair.is-ax-compact .sx-il-brand { width: 10px; height: 10px; }
    .sx-il-wpair.is-ax-compact .sx-il-glyph { width: 10px; height: 10px; }
    .sx-il-wpair.is-ax-compact .sx-il-kolchip.is-compact { height: 15px; padding: 0 3px 0 1px; gap: 2px; }
    .sx-il-wpair.is-ax-compact .sx-il-kolchip.is-no-av { padding: 0 3px; }
    .sx-il-wpair.is-axiom-subline {
      position: absolute;
      left: 56px;
      bottom: 3px;
      margin-left: 0;
      max-width: calc(100% - 60px);
      overflow: hidden;
      z-index: 2;
      gap: 3px;
    }
    .sx-il-wpair.is-axiom-subline .sx-il-wchip,
    .sx-il-wpair.is-axiom-subline .sx-il-ibox,
    .sx-il-wpair.is-axiom-subline .sx-il-kolchip { height: 16px; font-size: 9.5px; }
    .sx-il-wpair.is-axiom-subline .sx-il-ibox { width: 16px; }
    .sx-il-wpair.is-axiom-subline .sx-il-kol-av,
    .sx-il-wpair.is-axiom-subline .sx-il-kol-av-mono { width: 12px; height: 12px; }
    .sx-il-wpair.is-axiom-subline .sx-il-kol-name { max-width: 76px; }
    [data-sx-row-stacked="1"] {
      position: relative !important;
      align-items: flex-start !important;
      padding-top: 3px !important;
      height: 48px !important;
    }
    [data-sx-row-stacked="1"] > :nth-child(2):not([data-sx-ui]) { margin-top: 3px; }
    .sx-il-ibox {
      justify-content: center;
      width: 17px;
      height: 17px;
      padding: 0;
      border-radius: 3px;
      background: var(--sx-il-bg);
      border: 1px solid var(--sx-il-line);
      color: var(--sx-il-bundle);
      flex-shrink: 0;
    }
    .sx-il-wpair.is-row .sx-il-ibox { width: 18px; height: 18px; }
    .sx-il-ibox.t-creator { color: var(--sx-il-creator); border-color: rgba(226, 232, 240, 0.3); }
    .sx-il-ibox.t-bundle { color: var(--sx-il-hold); border-color: rgba(54, 211, 153, 0.32); }
    .sx-il-ibox.t-aged, .sx-il-ibox.is-mkt { color: var(--sx-il-aged); border-color: rgba(56, 189, 248, 0.34); }
    .sx-il-ibox.t-relay, .sx-il-ibox.t-funded { color: var(--sx-il-relay); border-color: var(--sx-il-line); }
    .sx-il-ibox.is-sold, .sx-il-ibox.is-dump {
      color: var(--sx-il-sold);
      border-color: rgba(255, 92, 108, 0.42);
    }
    /* A sniper is an outside buyer: it keeps its own colour when it sells, so it never reads as an insider exit. */
    .sx-il-ibox.t-sniper, .sx-il-ibox.t-sniper.is-sold { color: var(--sx-il-sniper); border-color: rgba(238, 143, 207, 0.34); }
    .sx-il-ibox.is-mkt.is-sold { border-color: rgba(255, 92, 108, 0.36); color: var(--sx-il-aged); }
    .sx-il-wchip {
      height: 18px;
      padding: 0 4px;
      gap: 3px;
      border-radius: 3px;
      font-size: 10px;
      font-weight: 500;
      color: var(--sx-il-ink);
      background: var(--sx-il-bg);
      border: 1px solid var(--sx-il-line);
      flex-shrink: 0;
    }
    .sx-il-wchip.is-icon-only { width: 18px; padding: 0; justify-content: center; }
    .sx-il-wchip .sx-il-glyph { color: var(--sx-il-bundle); }
    .sx-il-wchip.t-creator { border-color: rgba(226, 232, 240, 0.3); }
    .sx-il-wchip.t-creator .sx-il-glyph { color: var(--sx-il-creator); }
    .sx-il-wchip.t-bundle { border-color: rgba(54, 211, 153, 0.3); }
    .sx-il-wchip.t-bundle .sx-il-glyph { color: var(--sx-il-hold); }
    .sx-il-wchip.t-aged { border-color: rgba(56, 189, 248, 0.32); }
    .sx-il-wchip.t-aged .sx-il-glyph { color: var(--sx-il-aged); }
    .sx-il-wchip.t-relay .sx-il-glyph, .sx-il-wchip.t-funded .sx-il-glyph { color: var(--sx-il-relay); }
    .sx-il-wchip.is-sold, .sx-il-wchip.is-dump { border-color: rgba(255, 92, 108, 0.38); }
    .sx-il-wchip.is-sold .sx-il-glyph, .sx-il-wchip.is-dump .sx-il-glyph { color: var(--sx-il-sold); }
    .sx-il-wchip.t-sniper, .sx-il-wchip.t-sniper.is-sold { border-color: rgba(238, 143, 207, 0.32); }
    .sx-il-wchip.t-sniper .sx-il-glyph, .sx-il-wchip.t-sniper.is-sold .sx-il-glyph { color: var(--sx-il-sniper); }
    .sx-il-kolchip {
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      flex: 0 0 auto;
      height: 18px;
      padding: 0 5px 0 2px;
      gap: 4px;
      border-radius: 999px;
      font-family: "IBM Plex Sans", system-ui, -apple-system, sans-serif;
      font-size: 10px;
      font-weight: 600;
      line-height: 1;
      white-space: nowrap;
      color: var(--sx-il-ink);
      background: var(--sx-il-bg);
      border: 1px solid var(--sx-il-kol-side-line);
      max-width: 170px;
    }
    .sx-il-kolchip.is-main { border-color: var(--sx-il-kol-main-line); }
    .sx-il-kolchip.is-compact { padding: 0 3px 0 1.5px; gap: 2px; height: 16px; }
    .sx-il-kolchip.is-compact .sx-il-kol-av,
    .sx-il-kolchip.is-compact .sx-il-kol-av-mono { width: 12px; height: 12px; }
    .sx-il-kolchip.is-compact .sx-il-kol-role { font-size: 7.5px; padding: 1px 2px; letter-spacing: 0.01em; }
    .sx-il-kol-av {
      width: 13px;
      height: 13px;
      border-radius: 50%;
      object-fit: cover;
      flex: none;
      display: block;
      background: #1e293b;
    }
    .sx-il-kol-av-mono {
      width: 13px;
      height: 13px;
      border-radius: 50%;
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 8.5px;
      font-weight: 700;
      color: #0b1020;
      background: var(--sx-il-kol-side);
    }
    .sx-il-kolchip.is-main .sx-il-kol-av-mono { background: var(--sx-il-kol-main); }
    .sx-il-kol-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      max-width: 88px;
      color: var(--sx-il-ink);
    }
    .sx-il-kol-role {
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.03em;
      padding: 1px 3px;
      border-radius: 3px;
      background: var(--sx-il-kol-side-bg);
      color: var(--sx-il-kol-side);
      flex: none;
    }
    .sx-il-kolchip.is-main .sx-il-kol-role {
      background: var(--sx-il-kol-main-bg);
      color: var(--sx-il-kol-main);
    }
    .sx-il-wtag {
      height: 18px;
      padding: 0 5px;
      gap: 4px;
      border-radius: 3px;
      font-size: 10.5px;
      font-weight: 500;
      color: var(--sx-il-ink);
      background: var(--sx-il-bg);
      border: 1px solid var(--sx-il-line);
      margin-left: 4px;
      max-width: 248px;
    }
    .sx-il-wtag .sx-il-glyph { color: var(--sx-il-bundle); }
    .sx-il-wtag.t-creator .sx-il-glyph { color: var(--sx-il-creator); }
    .sx-il-wtag.t-bundle .sx-il-glyph { color: var(--sx-il-hold); }
    .sx-il-wtag.t-aged .sx-il-glyph { color: var(--sx-il-aged); }
    .sx-il-wtag.t-relay .sx-il-glyph, .sx-il-wtag.t-funded .sx-il-glyph { color: var(--sx-il-relay); }
    .sx-il-wtag.is-sold, .sx-il-wtag.is-dump { border-color: rgba(255, 92, 108, 0.34); }
    .sx-il-wtag.is-sold .sx-il-glyph, .sx-il-wtag.is-dump .sx-il-glyph { color: var(--sx-il-sold); }
    .sx-il-wtag.t-sniper, .sx-il-wtag.t-sniper.is-sold { border-color: rgba(238, 143, 207, 0.32); }
    .sx-il-wtag.t-sniper .sx-il-glyph, .sx-il-wtag.t-sniper.is-sold .sx-il-glyph { color: var(--sx-il-sniper); }
    .sx-il-wlbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; max-width: 175px; color: var(--sx-il-ink); }
    .sx-il-wtag.t-aged .sx-il-wlbl { color: var(--sx-il-aged); }
    .sx-il-wtag.t-relay .sx-il-wlbl, .sx-il-wtag.t-funded .sx-il-wlbl { color: var(--sx-il-ink2); }
    .sx-il-wsep { color: var(--sx-il-muted); flex: none; }
    .sx-il-wst { flex: none; font-weight: 500; color: var(--sx-il-ink2); }
    .sx-il-wst.is-hold { color: var(--sx-il-hold); }
    .sx-il-wst.is-sold { color: var(--sx-il-sold); }
    .sx-il-brand { width: 11px; height: 11px; border-radius: 2px; object-fit: contain; flex: none; display: block; }
    .sx-il-header .sx-il-brand, .sx-il-pill .sx-il-brand { width: 12px; height: 12px; }
    .sx-il-sol { width: 10px; height: 10px; border-radius: 2px; object-fit: contain; flex: none; display: block; }
    .sx-il-glyph { width: 11px; height: 11px; flex: none; display: block; }
    .sx-il-sol-val { display: inline-flex; align-items: center; gap: 2px; color: var(--sx-il-ink2); font-size: 10px; flex: none; }
    .sx-il-flag { width: 5px; height: 5px; border-radius: 50%; flex: none; background: var(--sx-il-sold); }
    .sx-il-flag.is-warn { background: var(--sx-il-amber); }
    .sx-il-chart-strip {
      position: absolute;
      top: 46px;
      right: 72px;
      z-index: 25;
      pointer-events: none;
      display: inline-flex;
      align-items: center;
    }
    .sx-il-chart-card {
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      height: 24px;
      border-radius: 4px;
      background: rgba(13, 17, 26, 0.94);
      border: 1px solid rgba(255, 92, 108, 0.38);
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
      overflow: hidden;
    }
    .sx-il-chart-chip {
      height: 100%;
      padding: 0 7px 0 8px;
      gap: 6px;
      border: 0;
      background: transparent;
      font-size: 11px;
      font-weight: 500;
      color: var(--sx-il-ink);
      cursor: pointer;
    }
    .sx-il-chart-chip:hover { background: rgba(255, 255, 255, 0.04); }
    .sx-il-chart-drop { color: var(--sx-il-sold); font-weight: 600; }
    .sx-il-chart-rem { color: var(--sx-il-ink2); font-weight: 400; }
    .sx-il-chart-x {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 100%;
      border: 0;
      border-left: 1px solid rgba(148, 163, 184, 0.16);
      background: transparent;
      color: var(--sx-il-muted);
      font: 400 13px/1 system-ui, sans-serif;
      cursor: pointer;
      padding: 0;
    }
    .sx-il-chart-x:hover { color: var(--sx-il-ink); background: rgba(255, 255, 255, 0.05); }
    .sx-il-sec-card {
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 3px;
      min-height: 46px;
      padding: 6px 8px;
      border-radius: 4px;
      border: 1px solid var(--sx-il-line);
      background: var(--sx-il-bg);
      color: var(--sx-il-ink);
      font: 500 11px/1.2 "IBM Plex Sans", system-ui, sans-serif;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
    }
    .sx-il-sec-card.is-full {
      width: 100%;
      min-height: 44px;
      padding: 7px 10px;
      text-align: left;
    }
    .sx-il-sec-card .sx-il-sec-top { display: inline-flex; align-items: center; gap: 5px; color: var(--sx-il-ink); }
    .sx-il-sec-card .sx-il-sec-sub { font-size: 10px; color: var(--sx-il-ink2); }
    [data-sx-accent] { box-shadow: inset 2px 0 0 var(--sx-row-accent, var(--sx-il-bundle)); }
    [data-sx-accent="creator"] { --sx-row-accent: var(--sx-il-creator); }
    [data-sx-accent="bundle"] { --sx-row-accent: var(--sx-il-hold); }
    [data-sx-accent="aged"] { --sx-row-accent: var(--sx-il-aged); }
    [data-sx-accent="relay"] { --sx-row-accent: var(--sx-il-relay); }
    [data-sx-accent="funded"] { --sx-row-accent: var(--sx-il-relay); }
    [data-sx-accent="exit"] { --sx-row-accent: var(--sx-il-sold); }
    [data-sx-accent="dump"] { --sx-row-accent: var(--sx-il-sold); }
    [data-sx-accent="kol-side"] { --sx-row-accent: var(--sx-il-kol-side); }
    [data-sx-accent="kol-main"] { --sx-row-accent: var(--sx-il-kol-main); }
    [data-sx-accent="sniper"] { --sx-row-accent: var(--sx-il-sniper); }
    @media (prefers-reduced-motion: reduce) {
      .sx-il-pill, .sx-il-header { transition: none; }
    }
  `;

  function pctOf(bps, digits = 1) {
    return (Number(bps ?? 0) / 100).toFixed(digits);
  }

  function pctRound(bps) {
    const n = Number(bps ?? 0) / 100;
    return n >= 10 ? `${Math.round(n)}%` : `${n.toFixed(1)}%`;
  }

  function ageDaysFromIso(iso) {
    if (!iso) return null;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    return Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
  }

  function tierShort(t) {
    const m = /^tier\s*(\d+)$/i.exec(String(t ?? ""));
    return m ? `T${m[1]}` : "T0";
  }

  function sourceName(s) {
    const k = String(s ?? "").toLowerCase();
    if (SOURCES[k]) return SOURCES[k];
    return k && k !== "unknown" ? k.charAt(0).toUpperCase() + k.slice(1) : "Direct";
  }

  function classifyWalletRole(w) {
    if (w.walletStage === "creator") return { label: "Creator", compact: "DEV", tone: "creator" };
    if (w.walletStage === "final_holder") {
      const aged = w.roles?.includes("HUSHXIMA_AGED_WALLET") || w.coarseReasons?.includes("[AGED_COHORT]");
      return aged
        ? { label: "Aged", compact: "AGED", tone: "aged" }
        : { label: "Bundle", compact: "BND", tone: "bundle" };
    }
    if (w.walletStage === "backmev_relay") return { label: "BackMEV", compact: "RLY", tone: "relay" };
    if (w.walletStage === "cleanup_front") return { label: "Cleanup", compact: "CLN", tone: "relay" };
    if (w.roles?.includes("CREATOR_FEE_RECIPIENT")) return { label: "Creator fee", compact: "FEE", tone: "funded" };
    if (w.roles?.includes("RELAY_SUPPORT_SIGNER")) return { label: "Co-signer", compact: "SIG", tone: "relay" };
    const reason = ROLE_ORDER.find((r) => w.coarseReasons?.includes(r)) ?? w.coarseReasons?.[0] ?? "[RELAY]";
    return ROLE_MAP[reason] ?? ROLE_MAP["[RELAY]"];
  }

  function parseBucketCount(bucket) {
    const m = String(bucket ?? "").match(/\d+/);
    return m ? Number(m[0]) : null;
  }

  function currentSite() {
    const sim = SX_DEV_SIM ? (document.documentElement?.dataset?.sxSimHost || "") : "";
    const host = (sim || location.hostname || "").toLowerCase();
    if (host === "axiom.trade" || host.endsWith(".axiom.trade")) return "axiom";
    if (host === "trade.padre.gg" || host.endsWith(".padre.gg")) return "terminal";
    return null;
  }

  function isNonSolanaCoinPage(site) {
    const pathname = String(location.pathname || "").toLowerCase();
    if (site === "axiom") {
      const m = /[?&]chain=([^&#]+)/i.exec(String(location.search || ""));
      const chain = m ? m[1].toLowerCase() : "";
      if (chain && chain !== "sol" && chain !== "solana") return true;
      if (/^\/(?:eth|ethereum|base|bnb|bsc|arb|arbitrum)\//.test(pathname)) return true;
    }
    if (site === "terminal") {
      if (pathname.startsWith("/trade/") && !pathname.startsWith("/trade/solana/")) return true;
    }
    return false;
  }

  function findAxiomTradeInnerRow(row) {
    if (!row?.children) return row;
    for (let i = 0; i < row.children.length; i++) {
      const ch = row.children[i];
      const cls = String(ch.className || "");
      if (cls.includes("flex-row") || cls.includes("group")) return ch;
    }
    return row;
  }

  function isAxiomTradeSell(row) {
    const inner = findAxiomTradeInnerRow(row);
    const scopes = inner && inner !== row ? [inner, row] : [row];
    for (const sc of scopes) {
      if (!sc?.children) continue;
      for (let i = 0; i < sc.children.length; i++) {
        const ch = sc.children[i];
        if (ch.style?.order === "2") {
          const txt = (ch.textContent || "").trim().toLowerCase();
          if (txt === "sell" || txt.startsWith("sell ") || txt.startsWith("s ")) return true;
          if (txt === "buy" || txt.startsWith("buy ") || txt.startsWith("b ")) return false;
        }
      }
    }
    const typeNode = row.querySelector("[data-side], [data-trade-side], [data-type]");
    if (typeNode) {
      const v = String(
        typeNode.getAttribute("data-side") || typeNode.getAttribute("data-trade-side") || typeNode.getAttribute("data-type") || "",
      ).toLowerCase();
      if (v === "sell") return true;
      if (v === "buy") return false;
    }
    // Axiom compact trades encode side via text-decrease (red) / text-increase (green) on order:1 Amount cell or bg gradient
    for (const sc of scopes) {
      if (!sc?.children) continue;
      for (let i = 0; i < sc.children.length; i++) {
        const ch = sc.children[i];
        if (ch.style?.order === "1") {
          const cls = String(ch.className || "");
          if (cls.includes("text-decrease") || ch.querySelector?.(".text-decrease")) return true;
          if (cls.includes("text-increase") || ch.querySelector?.(".text-increase")) return false;
        }
      }
    }
    const bgCls = String(row.children?.[0]?.className || "");
    if (bgCls.includes("from-[#D13") || bgCls.includes("from-[#d13") || bgCls.includes("from-decrease")) return true;
    if (bgCls.includes("from-[#2FC") || bgCls.includes("from-[#2fc") || bgCls.includes("from-increase")) return false;
    if (inner?.querySelector?.(".text-decrease")) return true;
    if (inner?.querySelector?.(".text-increase")) return false;
    for (const sc of scopes) {
      if (!sc?.children) continue;
      for (let i = 0; i < sc.children.length; i++) {
        const ch = sc.children[i];
        if (ch.style?.order === "3" || ch.style?.order === "6") continue;
        const t = (ch.textContent || "").trim();
        if (t === "Sell" || t === "S") return true;
        if (t === "Buy" || t === "B") return false;
      }
    }
    return false;
  }

  function validAddr(v) {
    return typeof v === "string" && B58.test(v) ? v : null;
  }

  function isolateClick(el, onClick) {
    const stop = (e) => {
      e.stopPropagation();
      e.preventDefault();
    };
    el.addEventListener("pointerdown", stop);
    el.addEventListener("mousedown", stop);
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      // These chips live in the page's DOM; a page script's synthetic click must not open a coin or spend an unlock.
      if (e.isTrusted !== true) return;
      onClick(e);
    });
  }

  function findSlotChild(container, slotKey) {
    if (!container?.children) return null;
    for (let i = 0; i < container.children.length; i++) {
      const ch = container.children[i];
      if (ch.getAttribute?.("data-sx-slot") === slotKey) return ch;
    }
    return null;
  }

  function directChildOf(parent, descendant) {
    let cur = descendant;
    while (cur && cur.parentElement && cur.parentElement !== parent) cur = cur.parentElement;
    return cur && cur.parentElement === parent ? cur : null;
  }

  function setRowAccent(row, tone) {
    if (!row) return;
    if (!tone) {
      if (row.hasAttribute("data-sx-accent")) row.removeAttribute("data-sx-accent");
    } else if (row.getAttribute("data-sx-accent") !== tone) {
      row.setAttribute("data-sx-accent", tone);
    }
  }

  function setRowStacked(col, stacked) {
    if (!col) return;
    if (!stacked) {
      if (col.hasAttribute("data-sx-row-stacked")) col.removeAttribute("data-sx-row-stacked");
    } else if (col.getAttribute("data-sx-row-stacked") !== "1") {
      col.setAttribute("data-sx-row-stacked", "1");
    }
  }

  function removeStaleSlot(root, slotKey, keepContainer) {
    if (!root) return;
    for (const el of root.querySelectorAll(`[data-sx-slot="${slotKey}"]`)) {
      if (el.parentElement !== keepContainer) el.remove();
    }
  }

  function isSnitchxNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.tagName === "SNITCHX-HUD") return true;
    if (node.getAttribute?.("data-sx-ui") === "1") return true;
    return Boolean(node.closest?.('[data-sx-ui="1"]'));
  }

  function isRelevantDomNode(node) {
    if (!node || node.nodeType !== 1) return false;
    return !isSnitchxNode(node);
  }

  function createInline(opts = {}) {
    const onRequestLightBatch = opts.onRequestLightBatch ?? (() => {});
    const onInspectMint = opts.onInspectMint ?? (() => {});
    const onLookupWallet = opts.onLookupWallet ?? (() => {});
    const onLookupWalletsBatch = opts.onLookupWalletsBatch ?? (() => {});
    const onLiveMarket = opts.onLiveMarket ?? (() => {});
    const getAssetUrl = opts.getAssetUrl ?? ((p) => p);

    let enabled = true;
    let disposed = false;
    let observer = null;
    let scrollBound = false;
    let liveMarketBound = false;
    let batchTimer = 0;
    let repollTimer = 0;
    let repollDueAt = 0;
    let walletBatchTimer = 0;
    let scanTimer = 0;
    let scanRaf = 0;
    let chartDumpExpiryTimer = 0;
    let lastScanAt = 0;
    let solUsdPrice = 0;
    let liveMarket = { mint: null, marketCapUsd: null, marketCapSol: null, holders: {} };

    // bounded 600-entry LRU cache (20s known / 1.5s unknown / 1.5s pending / 2s partial / 60s non-launchpad TTL ±10% jitter)
    const lightCache = new Map();
    // bounded auto-repoll attempt counter per mint so fresh unknown/Tracing cards refresh without DOM mutation
    const repollAttempts = new Map();
    // bounded 600-entry LRU shelf wallet cache
    const shelfByPubkey = new Map();
    // bounded 2,500-entry LRU 100%-verified KOL main & active side-wallet cache
    const kolByPubkey = new Map();
    let kolApiBase = "";
    // bounded 256-entry modal lookup guard + 6/60s sliding window
    const queriedModalWallets = new Set();
    const modalLookupTimestamps = [];
    // bounded 1,200-entry batched inline wallet lookup guard + 200/60s sliding window
    const queriedInlineWallets = new Set();
    const pendingWalletLookups = new Set();
    const inlineLookupTimestamps = [];
    // bounded 24-entry dump history + dismissed chart toast ids
    const recentDumps = [];
    const dismissedDumpIds = new Set();
    const pendingMints = new Set();
    const inFlightMints = new Map(); // mint -> startedAtMs, capped by pending chunks
    let attributedByPubkey = new Map();
    // Outside wallets that bought the moment the open coin launched (full.snipers), minus anything attributed.
    let sniperByPubkey = new Map();

    let openState = {
      signed: false,
      paid: false,
      mint: null,
      light: null,
      full: null,
    };

    function mapSetLru(map, key, val, max) {
      if (map.has(key)) map.delete(key);
      else if (map.size >= max) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(key, val);
    }

    function lightGet(mint) {
      const entry = lightCache.get(mint);
      if (!entry) return null;
      if (entry.expiresAt <= Date.now()) {
        lightCache.delete(mint);
        return null;
      }
      lightCache.delete(mint);
      lightCache.set(mint, entry);
      return entry.item;
    }

    function shouldFeedUpgrade(prevItem, nextItem) {
      if (!prevItem) return true;
      if (prevItem.known === false) return true;
      if (prevItem.unrollPending === true) return true;
      if (prevItem.coverage === "partial" || prevItem.coverage === "retry_pending") return true;
      if (prevItem.launcher === "ORGANIC" && nextItem.launcher && nextItem.launcher !== "ORGANIC") return true;
      return false;
    }

    function jitteredTtl(baseMs) {
      return Math.round(baseMs * (0.9 + Math.random() * 0.2));
    }

    function isTransientLightItem(item) {
      if (!item || item.notLaunchpadToken === true) return false;
      return item.known === false || item.unrollPending === true || item.coverage === "retry_pending" || item.coverage === "partial";
    }

    function scheduleRepoll(targetAtMs) {
      if (!enabled || disposed) return;
      const now = Date.now();
      const dueAt = Math.max(now + REPOLL_MIN_DELAY_MS, targetAtMs);
      if (repollTimer && repollDueAt <= dueAt) return;
      clearTimeout(repollTimer);
      repollDueAt = dueAt;
      repollTimer = setTimeout(() => {
        repollTimer = 0;
        repollDueAt = 0;
        if (!enabled || disposed) return;
        scheduleScan();
        let nextEarliest = Infinity;
        const t = Date.now();
        for (const [m, entry] of lightCache.entries()) {
          if (!isTransientLightItem(entry.item)) continue;
          if ((repollAttempts.get(m) ?? 0) >= MAX_REPOLL_ATTEMPTS) continue;
          if (entry.expiresAt > t && entry.expiresAt < nextEarliest) nextEarliest = entry.expiresAt;
        }
        if (Number.isFinite(nextEarliest)) scheduleRepoll(nextEarliest + 30);
      }, Math.max(REPOLL_MIN_DELAY_MS, dueAt - now));
    }

    function lightSet(mint, item, { exact = true } = {}) {
      if (!validAddr(mint) || !item) return;
      const now = Date.now();
      const existing = lightCache.get(mint);
      if (!exact && existing?.exact && existing.expiresAt > now && !shouldFeedUpgrade(existing.item, item)) return;
      const isPending = item.unrollPending === true || item.coverage === "retry_pending";
      const isPartial = item.coverage === "partial";
      const isTransient = isTransientLightItem(item);
      let baseTtl;
      if (item.notLaunchpadToken === true) {
        baseTtl = LIGHT_TTL_NON_LP_MS;
        repollAttempts.delete(mint);
      } else if (isPending) {
        const tries = repollAttempts.get(mint) ?? 0;
        baseTtl = tries >= 6 ? 3_500 : LIGHT_TTL_PENDING_MS;
      } else if (item.known === false) {
        const tries = repollAttempts.get(mint) ?? 0;
        baseTtl = tries >= 6 ? 5_000 : tries >= 3 ? 2_500 : LIGHT_TTL_UNKNOWN_MS;
      } else if (isPartial) {
        const tries = repollAttempts.get(mint) ?? 0;
        baseTtl = tries >= 6 ? 4_000 : LIGHT_TTL_PARTIAL_MS;
      } else {
        baseTtl = LIGHT_TTL_KNOWN_MS;
        repollAttempts.delete(mint);
      }
      // Coalesce transient unknown/Tracing/partial expiries onto 250ms boundaries so cards from the
      // same launch wave re-poll together in one /v1/scan/light batch instead of scattering 1-mint calls.
      const expiresAt = isTransient
        ? Math.ceil((now + baseTtl) / 250) * 250
        : now + jitteredTtl(baseTtl);
      mapSetLru(lightCache, mint, { item, exact, expiresAt }, MAX_LIGHT_CACHE);
      if (isTransient) {
        const nextAttempts = (repollAttempts.get(mint) ?? 0) + (exact ? 1 : 0);
        if (exact) mapSetLru(repollAttempts, mint, nextAttempts, MAX_LIGHT_CACHE);
        if (nextAttempts < MAX_REPOLL_ATTEMPTS) {
          scheduleRepoll(expiresAt + 30);
        }
      }
    }

    function flushBatch() {
      batchTimer = 0;
      if (!enabled || disposed || !pendingMints.size) return;
      const now = Date.now();
      for (const [m, ts] of [...inFlightMints.entries()]) {
        if (now - ts > INFLIGHT_TIMEOUT_MS) inFlightMints.delete(m);
      }
      const ready = [];
      for (const m of pendingMints) {
        if (lightGet(m) || inFlightMints.has(m)) continue;
        ready.push(m);
      }
      pendingMints.clear();
      for (let i = 0; i < ready.length; i += BATCH_CHUNK_SIZE) {
        const chunk = ready.slice(i, i + BATCH_CHUNK_SIZE);
        for (const m of chunk) inFlightMints.set(m, now);
        onRequestLightBatch(chunk);
      }
    }

    function queueLight(mint) {
      if (!enabled || !validAddr(mint)) return;
      if (lightGet(mint)) return;
      const inflight = inFlightMints.get(mint);
      if (inflight && Date.now() - inflight <= INFLIGHT_TIMEOUT_MS) return;
      pendingMints.add(mint);
      if (!batchTimer) batchTimer = setTimeout(flushBatch, BATCH_DEBOUNCE_MS);
    }

    function liveMarketCapSol() {
      if (liveMarket.mint && openState.mint && liveMarket.mint !== openState.mint) return null;
      if (typeof liveMarket.marketCapSol === "number" && liveMarket.marketCapSol > 0) return liveMarket.marketCapSol;
      if (typeof liveMarket.marketCapUsd === "number" && liveMarket.marketCapUsd > 0 && solUsdPrice > 0) {
        return liveMarket.marketCapUsd / solUsdPrice;
      }
      return null;
    }

    function fmtSolShort(v) {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
      if (v >= 100) return v.toFixed(0);
      if (v >= 10) return v.toFixed(1);
      if (v >= 1) return v.toFixed(2);
      return v.toFixed(2);
    }

    function buildSolIconEl() {
      const img = document.createElement("img");
      img.className = "sx-il-sol";
      img.src = getAssetUrl("hud/brands/sol.svg");
      img.alt = "SOL";
      img.width = 10;
      img.height = 10;
      img.setAttribute("aria-hidden", "true");
      img.setAttribute("draggable", "false");
      return img;
    }

    function buildRoleGlyphEl(kind) {
      const shapes = ROLE_GLYPHS[kind] ?? ROLE_GLYPHS.bundle;
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("class", "sx-il-glyph");
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("width", "12");
      svg.setAttribute("height", "12");
      svg.setAttribute("aria-hidden", "true");
      for (const [tag, attrs] of shapes) {
        const el = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
        svg.appendChild(el);
      }
      return svg;
    }

    function openLauncherBrand() {
      const v = openState.full ?? openState.light;
      if (!v?.launcher) return null;
      return LAUNCHERS[v.launcher]?.brand || null;
    }

    function resolveKolAvatarUrls(kol) {
      const raw = typeof kol?.avatarUrl === "string" ? kol.avatarUrl.trim() : "";
      const urls = [];
      const fileMatch = raw.match(/\/([a-z0-9][a-z0-9_-]{0,63}\.(?:webp|png|jpg))(?:\?|$)/i);
      if (fileMatch?.[1]) {
        const local = getAssetUrl(`hud/kol-avatars/${fileMatch[1]}`);
        if (local) urls.push(local);
      }
      if (/^https?:\/\//i.test(raw)) {
        urls.push(raw);
      } else if (raw.startsWith("/") && kolApiBase) {
        urls.push(`${kolApiBase}${raw}`);
      }
      return urls;
    }

    function buildKolTooltip(kol) {
      const roleTag = kol.role === "side" ? `KOL Side Wallet (100% verified · Hop ${kol.hop || 1})` : "Verified KOL Main Wallet";
      const handlePart = kol.twitterHandle ? ` (@${kol.twitterHandle})` : kol.handle ? ` (@${kol.handle})` : "";
      const platPart = Array.isArray(kol.platforms) && kol.platforms.length ? ` · ${kol.platforms.map((p) => p.toUpperCase()).join("/")}` : "";
      const proofPart = kol.proofSummary ? ` · ${kol.proofSummary}` : "";
      return `snitchx ${roleTag}: ${kol.displayName || kol.handle}${handlePart}${platPart}${proofPart}`;
    }

    function buildKolChipEl(kol, { compact = false, modal = false, noAvatar = false } = {}) {
      const isMain = kol.role !== "side";
      const chip = document.createElement("span");
      chip.className = `sx-il-kolchip${isMain ? " is-main" : ""}${compact ? " is-compact" : ""}${noAvatar ? " is-no-av" : ""}`;
      chip.setAttribute("data-sx-kol", kol.kolSlug || "");
      chip.setAttribute("data-sx-kol-role", kol.role === "side" ? "side" : "main");
      if (!noAvatar) {
        const avUrls = resolveKolAvatarUrls(kol);
        const mono = String(kol.displayName || kol.handle || "K").trim().slice(0, 1).toUpperCase();
        if (avUrls.length > 0) {
          let urlIdx = 0;
          const img = document.createElement("img");
          img.className = "sx-il-kol-av";
          img.src = avUrls[0];
          img.alt = "";
          img.width = 13;
          img.height = 13;
          img.setAttribute("aria-hidden", "true");
          img.setAttribute("draggable", "false");
          img.addEventListener("error", () => {
            urlIdx += 1;
            if (urlIdx < avUrls.length) {
              img.src = avUrls[urlIdx];
              return;
            }
            const fallback = document.createElement("span");
            fallback.className = "sx-il-kol-av-mono";
            fallback.textContent = mono;
            img.replaceWith(fallback);
          });
          chip.appendChild(img);
        } else {
          const m = document.createElement("span");
          m.className = "sx-il-kol-av-mono";
          m.textContent = mono;
          chip.appendChild(m);
        }
      }
      if (!compact || modal) {
        const nameEl = document.createElement("span");
        nameEl.className = "sx-il-kol-name";
        nameEl.textContent = kol.displayName || kol.handle || "KOL";
        chip.appendChild(nameEl);
      }
      const roleEl = document.createElement("span");
      roleEl.className = "sx-il-kol-role";
      roleEl.textContent = modal
        ? (isMain ? "KOL MAIN" : `KOL SIDE H${kol.hop || 1}`)
        : (isMain ? "KOL" : "SIDE");
      chip.appendChild(roleEl);
      return chip;
    }

    /*
     * Whose balance wins: ours (read from chain) or the trading page's. Same rule as chainBalancesLive /
     * walletHolding in hud/kit.js — this script cannot import, so keep the two in step.
     * While the backend exit watch runs, the chain read is the answer; scraped page rows are never expired,
     * so a wallet that left the page's holder list would otherwise keep its last non-zero figure forever.
     */
    function chainBalancesLive() {
      const f = openState.full;
      if (!f || !openState.mint || f.mint !== openState.mint || f.watchActive !== true) return false;
      return f.watchUntilMs == null || f.watchUntilMs > Date.now();
    }
    /** Same rule as sniperBalanceLive in hud/kit.js: our sniper figure wins only after a recent chain read. */
    function sniperBalanceLive(sn) {
      const at = sn?.balanceReadAtMs;
      return chainBalancesLive() && typeof at === "number" && Number.isFinite(at) && Date.now() - at < 60_000;
    }
    function walletHolding(w, pageH, chainLive) {
      const clamp = (v) => { const x = Number(v ?? 0); return Number.isFinite(x) ? Math.max(0, Math.min(10_000, x)) : 0; };
      const pr = pageH?.remainingBps;
      const pageRem = typeof pr === "number" && Number.isFinite(pr) && pr >= 0 && pr <= 10_000 ? pr : null;
      const usePage = !chainLive && pageRem !== null;
      const remBps = usePage ? pageRem : clamp(w?.remainingBps);
      const boughtBps = Math.max(clamp(w?.boughtBps), remBps);
      const ps = pageH?.holdingSol;
      const pageSol = typeof ps === "number" && Number.isFinite(ps) && ps >= 0 ? ps : null;
      const pageAgrees = !chainLive || (pageRem !== null && Math.abs(pageRem - remBps) <= Math.max(5, remBps * 0.05));
      return { remBps, boughtBps, pageHoldingSol: pageAgrees ? pageSol : null };
    }

    function resolveWalletIntel(pubkey) {
      if (!validAddr(pubkey)) return null;
      const attr = attributedByPubkey.get(pubkey) ?? null;
      const shelf = shelfByPubkey.get(pubkey) ?? null;
      const kol = kolByPubkey.get(pubkey) ?? null;
      const sniper = attr ? null : (sniperByPubkey.get(pubkey) ?? null);
      if (!attr && !shelf && !kol && !sniper) return null;
      const liveH = (liveMarket.mint === openState.mint && liveMarket.holders?.[pubkey]) || null;
      const mcSol = liveMarketCapSol();
      const vOpen = openState.full ?? openState.light;
      const openL = vOpen?.launcher ? LAUNCHERS[vOpen.launcher] : null;
      const openBundledPlatform = openL?.bundled && vOpen?.launcher !== "UNKNOWN_BUNDLER" ? openL : null;
      const shelfSrcKey = shelf ? String(shelf.fundingSource ?? "").toLowerCase() : "";
      const shelfBrand = shelf ? SOURCE_BRANDS[shelfSrcKey] || null : null;

      if (attr) {
        const role = classifyWalletRole(attr);
        const held = walletHolding(attr, liveH, chainBalancesLive());
        const effRemBps = held.remBps;
        const effBoughtBps = held.boughtBps;
        const isMarketplace = role.tone !== "creator" && !(kol?.role === "main" && !shelf) && Boolean(
          shelf
          || attr.roles?.includes("HUSHXIMA_AGED_WALLET")
          || attr.roles?.includes("HUSHER_SPLIT_FUNDED_WALLET")
          || attr.coarseReasons?.includes("[AGED_COHORT]"),
        );
        const mktPlatName = openBundledPlatform?.label || (SOURCES[shelfSrcKey] || null);
        const roleLabel = isMarketplace
          ? (mktPlatName ? `${mktPlatName} · Marketplace wallet` : "Marketplace wallet")
          : role.label;
        const brandFile = isMarketplace
          ? (openBundledPlatform?.brand || shelfBrand || null)
          : (openLauncherBrand() || shelfBrand);
        const holdingSol = held.pageHoldingSol ?? (mcSol && effRemBps > 0 ? (effRemBps / 10_000) * mcSol : null);
        const boughtSol = typeof liveH?.boughtSol === "number"
          ? liveH.boughtSol
          : (typeof liveH?.boughtUsd === "number" && solUsdPrice > 0 ? liveH.boughtUsd / solUsdPrice : null);
        const soldSol = typeof liveH?.soldSol === "number"
          ? liveH.soldSol
          : (typeof liveH?.soldUsd === "number" && solUsdPrice > 0 ? liveH.soldUsd / solUsdPrice : null);
        const shelfNote = shelf
          ? ` · Marketplace ${tierShort(shelf.tier)} (${sourceName(shelf.fundingSource)}${ageDaysFromIso(shelf.fundedAtIso) != null ? `, ${ageDaysFromIso(shelf.fundedAtIso)}d` : ""})`
          : "";
        const kolNote = kol ? ` · ${buildKolTooltip(kol)}` : "";
        const soldOut = effBoughtBps > 0 && effRemBps === 0;
        const holding = effRemBps > 0;
        const pctPart = effBoughtBps > 0
          ? ` · ${pctOf(effBoughtBps)}% -> ${pctOf(effRemBps)}%${soldOut ? " (Sold)" : " (Holding)"}`
          : "";
        const solParts = [];
        if (boughtSol != null) solParts.push(`${fmtSolShort(boughtSol)} SOL bought`);
        if (soldSol != null && soldSol > 0) solParts.push(`${fmtSolShort(soldSol)} SOL sold`);
        if (holdingSol != null && holdingSol > 0) solParts.push(`${fmtSolShort(holdingSol)} SOL held`);
        const solPart = solParts.length ? ` · ${solParts.join(" / ")}` : "";
        const glyphKind = isMarketplace
          ? "aged"
          : role.tone === "creator"
            ? "creator"
            : role.tone === "aged"
              ? "aged"
              : (role.tone === "relay" || role.tone === "funded")
                ? "relay"
                : "bundle";
        const baseTone = isMarketplace ? "aged" : role.tone;
        return {
          pubkey,
          attributed: true,
          shelf: Boolean(shelf),
          marketplace: isMarketplace,
          kol,
          label: roleLabel,
          compact: isMarketplace ? "MKT" : role.compact,
          glyphKind,
          brandFile,
          tone: soldOut ? "exit" : baseTone,
          soldOut,
          holding,
          boughtBps: effBoughtBps,
          remainingBps: effRemBps,
          boughtSol,
          soldSol,
          holdingSol,
          tooltip: `snitchx: ${roleLabel}${pctPart}${solPart}${shelfNote}${kolNote}`,
        };
      }
      if (sniper) {
        const held = walletHolding(sniper, liveH, sniperBalanceLive(sniper));
        const chainBought = Number(sniper.boughtSolLamports ?? 0);
        const chainSold = Number(sniper.soldSolLamports ?? 0);
        const boughtSol = Number.isFinite(chainBought) && chainBought > 0
          ? chainBought / 1e9
          : (typeof liveH?.boughtSol === "number" ? liveH.boughtSol : null);
        const soldSol = Number.isFinite(chainSold) && chainSold > 0
          ? chainSold / 1e9
          : (typeof liveH?.soldSol === "number" ? liveH.soldSol : null);
        const holdingSol = held.pageHoldingSol ?? (mcSol && held.remBps > 0 ? (held.remBps / 10_000) * mcSol : null);
        const soldOut = held.boughtBps > 0 && held.remBps === 0;
        const pctPart = held.boughtBps > 0
          ? ` · ${pctOf(held.boughtBps)}% -> ${pctOf(held.remBps)}%${soldOut ? " (Sold)" : " (Holding)"}`
          : "";
        const solParts = [];
        if (boughtSol != null && boughtSol > 0) solParts.push(`${fmtSolShort(boughtSol)} SOL bought`);
        if (soldSol != null && soldSol > 0) solParts.push(`${fmtSolShort(soldSol)} SOL sold`);
        if (holdingSol != null && holdingSol > 0) solParts.push(`${fmtSolShort(holdingSol)} SOL held`);
        const kolNote = kol ? ` · ${buildKolTooltip(kol)}` : "";
        return {
          pubkey,
          attributed: false,
          sniper: true,
          shelf: Boolean(shelf),
          marketplace: false,
          kol,
          label: "Sniper",
          compact: "SNP",
          glyphKind: "sniper",
          brandFile: null,
          tone: "sniper",
          soldOut,
          holding: held.remBps > 0,
          boughtBps: held.boughtBps,
          remainingBps: held.remBps,
          boughtSol,
          soldSol,
          holdingSol,
          tooltip: `snitchx: Sniper · bought the moment it launched, not the launch team${pctPart}${solParts.length ? ` · ${solParts.join(" / ")}` : ""}${kolNote}`,
        };
      }
      if (shelf) {
        const age = ageDaysFromIso(shelf.fundedAtIso);
        const t = tierShort(shelf.tier);
        const src = sourceName(shelf.fundingSource);
        const platName = SOURCES[shelfSrcKey] || openBundledPlatform?.label || null;
        const mktLabel = platName ? `${platName} · Marketplace wallet` : "Marketplace wallet";
        const kolNote = kol ? ` · ${buildKolTooltip(kol)}` : "";
        return {
          pubkey,
          attributed: false,
          shelf: true,
          marketplace: true,
          kol,
          label: mktLabel,
          compact: "MKT",
          glyphKind: "aged",
          brandFile: shelfBrand || openBundledPlatform?.brand || null,
          tone: "aged",
          soldOut: false,
          holding: false,
          boughtBps: 0,
          remainingBps: 0,
          boughtSol: null,
          soldSol: null,
          holdingSol: null,
          tooltip: `snitchx marketplace wallet: ${t} · Funded via ${src}${age != null ? ` · ${age}d old` : ""} · ${shelf.state ?? "ready"}${kolNote}`,
        };
      }
      const isSide = kol.role === "side";
      return {
        pubkey,
        attributed: false,
        shelf: false,
        marketplace: false,
        kol,
        kolOnly: true,
        label: isSide ? `${kol.displayName} · KOL Side Wallet` : `${kol.displayName} · KOL Main Wallet`,
        compact: isSide ? "SIDE" : "KOL",
        glyphKind: "bundle",
        brandFile: null,
        tone: isSide ? "kol-side" : "kol-main",
        soldOut: false,
        holding: false,
        boughtBps: 0,
        remainingBps: 0,
        boughtSol: null,
        soldSol: null,
        holdingSol: null,
        tooltip: buildKolTooltip(kol),
      };
    }

    function flushWalletLookupBatch() {
      walletBatchTimer = 0;
      if (!enabled || disposed || !currentSite() || !openState.signed || !openState.paid || !pendingWalletLookups.size) {
        pendingWalletLookups.clear();
        return;
      }
      const now = Date.now();
      while (inlineLookupTimestamps.length && now - inlineLookupTimestamps[0] >= INLINE_LOOKUP_WINDOW_MS) {
        inlineLookupTimestamps.shift();
      }
      const budget = Math.max(0, INLINE_LOOKUP_MAX_PER_MIN - inlineLookupTimestamps.length);
      if (budget === 0) {
        pendingWalletLookups.clear();
        return;
      }
      const ready = [];
      for (const pk of pendingWalletLookups) {
        if (ready.length >= budget) break;
        if (shelfByPubkey.has(pk) || queriedInlineWallets.has(pk)) continue;
        if (queriedInlineWallets.size >= MAX_QUERIED_INLINE_WALLETS) {
          const oldest = queriedInlineWallets.values().next().value;
          if (oldest !== undefined) queriedInlineWallets.delete(oldest);
        }
        queriedInlineWallets.add(pk);
        inlineLookupTimestamps.push(now);
        ready.push(pk);
      }
      pendingWalletLookups.clear();
      for (let i = 0; i < ready.length; i += WALLET_LOOKUP_CHUNK_SIZE) {
        onLookupWalletsBatch(ready.slice(i, i + WALLET_LOOKUP_CHUNK_SIZE));
      }
    }

    function queueWalletLookup(pubkey) {
      if (!enabled || disposed || !currentSite() || !openState.signed || !openState.paid || !validAddr(pubkey)) return;
      if (shelfByPubkey.has(pubkey) || queriedInlineWallets.has(pubkey) || pendingWalletLookups.has(pubkey)) return;
      pendingWalletLookups.add(pubkey);
      if (!walletBatchTimer) walletBatchTimer = setTimeout(flushWalletLookupBatch, WALLET_LOOKUP_DEBOUNCE_MS);
    }

    function maybeLookupModalWallet(pubkey) {
      if (!currentSite() || !validAddr(pubkey) || !openState.signed || !openState.paid) return;
      if (shelfByPubkey.has(pubkey) || queriedModalWallets.has(pubkey)) return;
      const now = Date.now();
      while (modalLookupTimestamps.length && now - modalLookupTimestamps[0] >= MODAL_LOOKUP_WINDOW_MS) {
        modalLookupTimestamps.shift();
      }
      if (modalLookupTimestamps.length >= MODAL_LOOKUP_MAX_PER_MIN) return;
      modalLookupTimestamps.push(now);
      if (queriedModalWallets.size >= MAX_QUERIED_MODAL) {
        const oldest = queriedModalWallets.values().next().value;
        if (oldest !== undefined) queriedModalWallets.delete(oldest);
      }
      queriedModalWallets.add(pubkey);
      onLookupWallet(pubkey);
    }

    function activeDumpForMint(mint) {
      if (!mint) return null;
      const cutoff = Date.now() - 45_000;
      for (let i = recentDumps.length - 1; i >= 0; i--) {
        if (recentDumps[i].mint === mint && recentDumps[i].atMs >= cutoff) return recentDumps[i];
      }
      return null;
    }

    function buildBrandEl(brandFile) {
      if (!brandFile) return null;
      const img = document.createElement("img");
      img.className = "sx-il-brand";
      img.src = getAssetUrl(`hud/brands/${brandFile}`);
      img.alt = "";
      img.width = 12;
      img.height = 12;
      img.setAttribute("aria-hidden", "true");
      img.setAttribute("draggable", "false");
      return img;
    }

    function buildCoinPillSpec(mint, verdict, { compact = false, pulse = false, devShelf = null } = {}) {
      if (!verdict || verdict.notLaunchpadToken === true) return null;
      const isPending = verdict.unrollPending === true || verdict.coverage === "retry_pending";
      if (!isPending && (verdict.known === false || verdict.coverage === "cold_requires_pro")) return null;
      if (isPending) {
        const tip = "snitchx: Tracing launch bundle and insider wallets…";
        const sig = `${mint}|pending|${compact ? 1 : 0}|${pulse ? 1 : 0}`;
        return {
          sig,
          mint,
          brand: null,
          organic: true,
          danger: false,
          warn: false,
          compact,
          pulse,
          text: "Tracing…",
          tooltip: tip,
        };
      }
      const L = LAUNCHERS[verdict.launcher] ?? LAUNCHERS.UNKNOWN_BUNDLER;
      const flags = Array.isArray(verdict.flags) ? verdict.flags : [];
      const plat = !L.bundled ? resolveLaunchPlatform(verdict) : null;
      const hasDanger = flags.some((f) => DANGER_FLAGS.has(f)) || Boolean(activeDumpForMint(mint));
      const hasWarn = flags.some((f) => WARN_FLAGS.has(f)) || Boolean(devShelf);
      const rem = verdict.insiderRemainingBps ?? verdict.insiderBoughtBps ?? 0;
      const bought = verdict.insiderBoughtBps ?? 0;
      const text = L.bundled
        ? (rem > 0 || bought > 0 ? `${compact ? L.short : L.label} · ${pctRound(rem)}` : (compact ? L.short : L.label))
        : plat
          ? (compact ? `ORG · ${plat.short}` : `Organic · ${plat.label}`)
          : (compact ? "ORG" : "Organic");
      const flagText = flags.map((f) => FLAG_LABELS[f]).filter(Boolean).join(", ");
      const devNote = devShelf ? ` · Dev on aged shelf (${tierShort(devShelf.tier)})` : "";
      const repeatRaw = verdict.repeatDev?.priorLaunchCount ?? verdict.repeatDevPriorLaunches ?? 0;
      const repeat = repeatRaw > 0 && repeatRaw <= MAX_REAL_REPEAT ? repeatRaw : 0;
      const repeatNote = repeat > 0 ? ` · ${repeat} prior launches` : "";
      const tip = `snitchx: ${L.label}${bought ? ` · bought ${pctOf(bought)}% -> holding ${pctOf(rem)}%` : ""}${repeatNote}${flagText ? ` · ${flagText}` : ""}${devNote}`;
      const sig = `${mint}|${verdict.launcher}|${plat?.flag ?? ""}|${rem}|${bought}|${hasDanger ? 1 : 0}|${hasWarn ? 1 : 0}|${compact ? 1 : 0}|${pulse ? 1 : 0}`;
      return {
        sig,
        mint,
        brand: (L.bundled ? L.brand : plat?.brand) || null,
        organic: !L.bundled,
        danger: hasDanger,
        warn: !hasDanger && hasWarn,
        compact,
        pulse,
        text,
        tooltip: tip,
      };
    }

    function upsertCoinPill(container, slotKey, spec, { prepend = false, afterEl = null } = {}) {
      if (!container) return;
      const existing = findSlotChild(container, slotKey);
      if (!spec) {
        if (existing) existing.remove();
        return;
      }
      if (existing && existing.dataset.sxSig === spec.sig) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `sx-il-pill${spec.compact ? " is-sm" : ""}${spec.pulse ? " is-pulse" : ""}${spec.organic ? " is-organic" : ""}${spec.danger ? " is-danger" : spec.warn ? " is-warn" : ""}`;
      btn.setAttribute("data-sx-ui", "1");
      btn.setAttribute("data-sx-slot", slotKey);
      btn.setAttribute("data-sx-sig", spec.sig);
      btn.setAttribute("data-sx-mint", spec.mint);
      btn.setAttribute("data-row-nav-ignore", "true");
      btn.title = spec.tooltip;
      btn.setAttribute("aria-label", spec.tooltip);
      const brandEl = buildBrandEl(spec.brand);
      if (brandEl) btn.appendChild(brandEl);
      const labelEl = document.createElement("span");
      labelEl.textContent = spec.text;
      btn.appendChild(labelEl);
      if (spec.danger || spec.warn) {
        const flagDot = document.createElement("span");
        flagDot.className = `sx-il-flag${spec.danger ? "" : " is-warn"}`;
        flagDot.setAttribute("aria-hidden", "true");
        btn.appendChild(flagDot);
      }
      isolateClick(btn, () => onInspectMint(spec.mint, { action: "inspect" }));
      if (existing) {
        existing.replaceWith(btn);
      } else if (afterEl && afterEl.parentElement === container) {
        afterEl.insertAdjacentElement("afterend", btn);
      } else if (prepend && container.firstChild) {
        container.insertBefore(btn, container.firstChild);
      } else {
        container.appendChild(btn);
      }
    }

    function upsertWalletTag(container, slotKey, intel, { mode = "row", compact = false, dump = false, afterEl = null, prepend = false, axiomCompact = false, axiomSubline = false } = {}) {
      if (!container) return;
      const existing = findSlotChild(container, slotKey);
      if (!intel) {
        if (existing) existing.remove();
        return;
      }
      const effMode = compact ? "icon" : mode;
      const isSold = Boolean(intel.soldOut);
      const isMkt = Boolean(intel.marketplace);
      const kol = intel.kol ?? null;
      const kolSig = kol ? `${kol.kolSlug}:${kol.role}:${kol.avatarUrl ?? ""}` : "";
      // Insiders and snipers both have a bag we track; marketplace-shelf and KOL-only tags do not.
      const tracksBag = Boolean(intel.attributed || intel.sniper);
      const rowPctTxt = tracksBag
        ? (isSold ? "0%" : (intel.remainingBps > 0 ? pctRound(intel.remainingBps) : null))
        : null;
      const modalStateTxt = tracksBag
        ? (isSold ? "Sold 0%" : (intel.remainingBps > 0 ? pctRound(intel.remainingBps) : null))
        : null;
      const sig = `${intel.pubkey}|${effMode}|${intel.tone}|${intel.glyphKind}|${intel.brandFile ?? ""}|${isMkt ? 1 : 0}|${kolSig}|${effMode === "modal" ? `${intel.label}|${modalStateTxt ?? ""}` : (rowPctTxt ?? "")}|${isSold ? 1 : 0}|${dump ? 1 : 0}|${axiomCompact ? 1 : 0}|${axiomSubline ? 1 : 0}`;
      if (existing && existing.dataset.sxSig === sig) return;

      let el;
      if (intel.kolOnly && kol) {
        el = document.createElement("span");
        el.className = `sx-il-wpair ${effMode === "icon" ? "is-compact" : "is-row"}${axiomCompact ? " is-ax-compact" : ""}${axiomSubline ? " is-axiom-subline" : ""} t-${intel.tone}`;
        el.appendChild(buildKolChipEl(kol, { compact: effMode === "icon", modal: effMode === "modal" }));
      } else if (effMode === "icon") {
        // Pure icon box(es): Box 1 = platform logo (or fallback glyph); Box 2 = separate shopping bag box if marketplace.
        el = document.createElement("span");
        el.className = `sx-il-wpair is-compact${axiomCompact ? " is-ax-compact" : ""} t-${intel.tone}${isSold ? " is-sold" : ""}${dump ? " is-dump" : ""}`;
        const box1 = document.createElement("span");
        box1.className = `sx-il-ibox t-${intel.tone}${isSold ? " is-sold" : ""}${dump ? " is-dump" : ""}`;
        const brandEl = buildBrandEl(intel.brandFile);
        if (brandEl) box1.appendChild(brandEl);
        else box1.appendChild(buildRoleGlyphEl(isMkt ? "bag" : intel.glyphKind));
        el.appendChild(box1);
        if (isMkt && !(slotKey === "trade-wallet" && kol)) {
          const box2 = document.createElement("span");
          box2.className = `sx-il-ibox is-mkt${isSold ? " is-sold" : ""}${dump ? " is-dump" : ""}`;
          box2.appendChild(buildRoleGlyphEl("bag"));
          el.appendChild(box2);
        }
        if (kol) el.appendChild(buildKolChipEl(kol, { compact: true, noAvatar: axiomCompact }));
      } else if (effMode === "row") {
        // Compact Holders / Top Traders / Early Buyers marker: no platform name text; logo (+ % if attributed) + separate marketplace bag box.
        el = document.createElement("span");
        el.className = `sx-il-wpair is-row${axiomSubline ? " is-axiom-subline" : ""} t-${intel.tone}${isSold ? " is-sold" : ""}${dump ? " is-dump" : ""}`;
        const box1 = document.createElement("span");
        const brandEl = buildBrandEl(intel.brandFile);
        const showGlyph = !brandEl || intel.glyphKind === "creator";
        const iconOnly = !rowPctTxt && !(brandEl && showGlyph);
        box1.className = `sx-il-wchip t-${intel.tone}${isSold ? " is-sold" : ""}${dump ? " is-dump" : ""}${iconOnly ? " is-icon-only" : ""}`;
        if (brandEl) box1.appendChild(brandEl);
        if (showGlyph) box1.appendChild(buildRoleGlyphEl(intel.glyphKind));
        if (rowPctTxt) {
          const st = document.createElement("span");
          st.className = `sx-il-wst${isSold ? " is-sold" : intel.holding ? " is-hold" : ""}`;
          st.textContent = rowPctTxt;
          box1.appendChild(st);
        }
        el.appendChild(box1);
        if (isMkt && !(slotKey === "trade-wallet" && kol)) {
          const box2 = document.createElement("span");
          box2.className = `sx-il-ibox is-mkt${isSold ? " is-sold" : ""}${dump ? " is-dump" : ""}`;
          box2.appendChild(buildRoleGlyphEl("bag"));
          el.appendChild(box2);
        }
        if (kol) el.appendChild(buildKolChipEl(kol, { compact: false }));
      } else {
        // Wide modal header badge: logo + glyph + short role + status (+ KOL chip when matched).
        el = document.createElement("span");
        el.className = `sx-il-wtag t-${intel.tone}${isSold ? " is-sold" : ""}${dump ? " is-dump" : ""}`;
        const brandEl = buildBrandEl(intel.brandFile);
        if (brandEl) el.appendChild(brandEl);
        el.appendChild(buildRoleGlyphEl(isMkt ? "bag" : intel.glyphKind));
        const lbl = document.createElement("span");
        lbl.className = "sx-il-wlbl";
        lbl.textContent = brandEl && isMkt ? "Marketplace wallet" : intel.label;
        el.appendChild(lbl);
        if (modalStateTxt) {
          const sep = document.createElement("span");
          sep.className = "sx-il-wsep";
          sep.textContent = " · ";
          const st = document.createElement("span");
          st.className = `sx-il-wst${isSold ? " is-sold" : intel.holding ? " is-hold" : ""}`;
          st.textContent = modalStateTxt;
          el.append(sep, st);
        }
        if (kol) el.appendChild(buildKolChipEl(kol, { modal: true }));
      }

      el.setAttribute("data-sx-ui", "1");
      el.setAttribute("data-sx-slot", slotKey);
      el.setAttribute("data-sx-sig", sig);
      el.setAttribute("data-sx-wallet", intel.pubkey);
      el.setAttribute("data-sx-state", isSold ? "sold" : (intel.holding ? "holding" : "watch"));
      el.setAttribute("data-row-nav-ignore", "true");
      el.title = intel.tooltip;
      el.setAttribute("aria-label", intel.tooltip);

      if (existing) {
        existing.replaceWith(el);
      } else if (afterEl && afterEl.parentElement === container) {
        afterEl.insertAdjacentElement("afterend", el);
      } else if (prepend && container.firstChild) {
        container.insertBefore(el, container.firstChild);
      } else {
        container.appendChild(el);
      }
    }

    function upsertHeaderChip(container, afterEl) {
      if (!container) return;
      const v = openState.full ?? openState.light;
      const mint = openState.mint;
      const existing = findSlotChild(container, "coin-header");
      if (!mint || !v || v.notLaunchpadToken === true || v.known === false || v.coverage === "cold_requires_pro") {
        if (existing) existing.remove();
        return;
      }
      const L = LAUNCHERS[v.launcher] ?? LAUNCHERS.UNKNOWN_BUNDLER;
      const plat = !L.bundled ? resolveLaunchPlatform(v) : null;
      const dump = activeDumpForMint(mint);
      const flags = Array.isArray(v.flags) ? v.flags : [];
      const n = v.wallets ? v.wallets.length : (v.linkedWalletCount ?? 0);
      const repeatRaw = v.repeatDev?.priorLaunchCount ?? v.repeatDevPriorLaunches ?? 0;
      const repeat = repeatRaw > 0 && repeatRaw <= MAX_REAL_REPEAT ? repeatRaw : 0;
      const bought = v.insiderBoughtBps ?? 0;
      const rem = v.insiderRemainingBps ?? 0;
      const allSold = L.bundled && bought > 0 && rem === 0;
      const holding = L.bundled && rem > 0;
      const activelySelling = Boolean(dump && rem > 0);
      const isDanger = activelySelling || (!allSold && flags.some((f) => DANGER_FLAGS.has(f)));
      const needUnlock = !openState.full && openState.signed && openState.paid && n > 0;
      const mcSol = liveMarketCapSol();
      const holdSolTxt = holding && mcSol ? fmtSolShort((rem / 10_000) * mcSol) : null;
      const subText = allSold
        ? "Sold 0%"
        : activelySelling
          ? `Selling · ${pctOf(rem)}%`
          : holding
            ? `Hold ${pctOf(rem)}%`
            : (L.bundled && n > 1 ? `${n} wallets` : plat ? `via ${plat.label}` : "Organic");
      const sig = `${mint}|${v.launcher}|${plat?.flag ?? ""}|${bought}|${rem}|${holdSolTxt ?? ""}|${n}|${repeat}|${needUnlock ? 1 : 0}|${activelySelling ? 1 : 0}|${isDanger ? 1 : 0}`;
      if (existing && existing.dataset.sxSig === sig) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `sx-il-header${!L.bundled ? " is-organic" : ""}${isDanger ? " is-danger" : allSold ? " is-exited" : holding ? " is-holding" : ""}`;
      btn.setAttribute("data-sx-ui", "1");
      btn.setAttribute("data-sx-slot", "coin-header");
      btn.setAttribute("data-sx-sig", sig);
      btn.setAttribute("data-sx-mint", mint);
      btn.setAttribute("data-row-nav-ignore", "true");
      const tipRepeat = repeat > 0 ? ` · ${repeat} prior launches` : "";
      const tipPlat = plat ? ` · via ${plat.label}` : "";
      btn.title = `snitchx: ${L.label}${tipPlat} · Bought ${pctOf(bought)}% -> Holding ${pctOf(rem)}%${holdSolTxt ? ` (${holdSolTxt} SOL)` : ""}${tipRepeat}${needUnlock ? " · Click to unlock wallets" : ""}`;
      const brandEl = buildBrandEl(L.bundled ? L.brand : plat?.brand);
      if (brandEl) btn.appendChild(brandEl);
      const main = document.createElement("span");
      main.textContent = L.label;
      btn.appendChild(main);
      if (L.bundled && (allSold || holding || activelySelling)) {
        const dot = document.createElement("span");
        dot.className = `sx-il-sdot${allSold || activelySelling ? " is-sold" : " is-hold"}`;
        dot.setAttribute("aria-hidden", "true");
        btn.appendChild(dot);
      }
      const sub = document.createElement("span");
      sub.className = `sx-il-sub${allSold || isDanger ? " is-sold" : holding ? " is-hold" : ""}`;
      sub.textContent = subText;
      if (holdSolTxt) {
        sub.append(document.createTextNode(" · "), buildSolIconEl(), document.createTextNode(holdSolTxt));
      }
      btn.appendChild(sub);
      if (repeat > 0) {
        const rep = document.createElement("span");
        rep.className = "sx-il-sub";
        rep.textContent = `· ${repeat}x`;
        btn.appendChild(rep);
      }
      if (needUnlock) {
        const cta = document.createElement("span");
        cta.className = "sx-il-cta";
        cta.textContent = `· Unlock ${n}`;
        btn.appendChild(cta);
      }
      isolateClick(btn, () => onInspectMint(mint, { action: needUnlock ? "unlock" : "inspect" }));
      if (existing) existing.replaceWith(btn);
      else if (afterEl && afterEl.parentElement === container) afterEl.insertAdjacentElement("afterend", btn);
      else container.appendChild(btn);
    }

    function upsertSecurityCard(container, { beforeEl = null, fullWidth = false } = {}) {
      if (!container) return;
      const v = openState.full ?? openState.light;
      const mint = openState.mint;
      const existing = findSlotChild(container, "sec-summary");
      if (!mint || !v || v.notLaunchpadToken === true || v.known === false || v.coverage === "cold_requires_pro") {
        if (existing) existing.remove();
        return;
      }
      const L = LAUNCHERS[v.launcher] ?? LAUNCHERS.UNKNOWN_BUNDLER;
      const plat = !L.bundled ? resolveLaunchPlatform(v) : null;
      const n = v.wallets ? v.wallets.length : (v.linkedWalletCount ?? 0);
      const sig = `${mint}|${v.launcher}|${plat?.flag ?? ""}|${v.insiderRemainingBps ?? 0}|${n}|${fullWidth ? 1 : 0}`;
      if (existing && existing.dataset.sxSig === sig) return;
      const card = document.createElement("button");
      card.type = "button";
      card.className = `sx-il-sec-card${fullWidth ? " is-full" : ""}`;
      card.setAttribute("data-sx-ui", "1");
      card.setAttribute("data-sx-slot", "sec-summary");
      card.setAttribute("data-sx-sig", sig);
      card.setAttribute("data-row-nav-ignore", "true");
      const top = document.createElement("span");
      top.className = "sx-il-sec-top";
      const brandEl = buildBrandEl(L.bundled ? L.brand : plat?.brand);
      if (brandEl) top.appendChild(brandEl);
      const t = document.createElement("span");
      t.textContent = plat ? `snitchx · ${L.label} · ${plat.label}` : `snitchx · ${L.label}`;
      top.appendChild(t);
      const sub = document.createElement("span");
      sub.className = "sx-il-sec-sub";
      sub.textContent = `${pctOf(v.insiderRemainingBps ?? 0)}% insiders left · ${n} wallet${n === 1 ? "" : "s"}`;
      card.append(top, sub);
      isolateClick(card, () => onInspectMint(mint, { action: "inspect" }));
      if (existing) existing.replaceWith(card);
      else if (beforeEl && beforeEl.parentElement === container) container.insertBefore(card, beforeEl);
      else container.appendChild(card);
    }

    function upsertChartOverlay() {
      const iframe = document.querySelector('iframe[title="Financial Chart"]');
      const host = iframe?.parentElement || document.querySelector("[data-sx-chart-host]");
      if (!host) return;
      const v = openState.full ?? openState.light;
      const mint = openState.mint;
      const existing = findSlotChild(host, "chart-strip");
      const dump = activeDumpForMint(mint);
      const ageMs = dump ? Date.now() - dump.atMs : Infinity;
      const show = Boolean(
        mint && v && v.known !== false && v.notLaunchpadToken !== true
        && dump && !dismissedDumpIds.has(dump.id) && ageMs < 30_000,
      );
      if (!show) {
        clearTimeout(chartDumpExpiryTimer);
        chartDumpExpiryTimer = 0;
        if (existing) existing.remove();
        return;
      }
      clearTimeout(chartDumpExpiryTimer);
      chartDumpExpiryTimer = setTimeout(() => {
        chartDumpExpiryTimer = 0;
        upsertChartOverlay();
      }, Math.max(50, 30_000 - ageMs + 25));
      const L = LAUNCHERS[v.launcher] ?? LAUNCHERS.UNKNOWN_BUNDLER;
      const remBps = v.insiderRemainingBps ?? 0;
      const sig = `${mint}|${dump.id}|${dump.dropBps}|${remBps}`;
      if (existing && existing.dataset.sxSig === sig) return;
      const wrap = document.createElement("div");
      wrap.className = "sx-il-chart-strip";
      wrap.setAttribute("data-sx-ui", "1");
      wrap.setAttribute("data-sx-slot", "chart-strip");
      wrap.setAttribute("data-sx-sig", sig);
      const card = document.createElement("div");
      card.className = "sx-il-chart-card";
      card.setAttribute("data-sx-ui", "1");
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "sx-il-chart-chip";
      chip.setAttribute("data-sx-ui", "1");
      chip.setAttribute("data-row-nav-ignore", "true");
      const brandEl = buildBrandEl(L.brand);
      if (brandEl) chip.appendChild(brandEl);
      const dot = document.createElement("span");
      dot.className = "sx-il-sdot is-sold";
      dot.setAttribute("aria-hidden", "true");
      const nameEl = document.createElement("span");
      nameEl.textContent = L.label;
      const dropEl = document.createElement("span");
      dropEl.className = "sx-il-chart-drop";
      dropEl.textContent = `Sold -${pctOf(dump.dropBps)}%`;
      const remEl = document.createElement("span");
      remEl.className = "sx-il-chart-rem";
      remEl.textContent = `· ${pctOf(remBps)}% left`;
      chip.append(dot, nameEl, dropEl, remEl);
      isolateClick(chip, () => onInspectMint(mint, { action: "inspect" }));
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "sx-il-chart-x";
      closeBtn.setAttribute("data-sx-ui", "1");
      closeBtn.setAttribute("data-sx-dismiss", "1");
      closeBtn.setAttribute("aria-label", "Dismiss dump alert");
      closeBtn.title = "Dismiss";
      closeBtn.textContent = "×";
      isolateClick(closeBtn, () => {
        if (dismissedDumpIds.size >= 48) {
          const oldest = dismissedDumpIds.values().next().value;
          if (oldest !== undefined) dismissedDumpIds.delete(oldest);
        }
        dismissedDumpIds.add(dump.id);
        wrap.remove();
      });
      card.append(chip, closeBtn);
      wrap.appendChild(card);
      if (existing) existing.replaceWith(wrap);
      else host.appendChild(wrap);
    }

    function syncChartMarkers() {
      const root = document.documentElement;
      if (!root) return;
      const mint = enabled ? openState.mint : null;
      const markers = [];
      if (mint) {
        const v = openState.full ?? openState.light;
        if (v && v.known !== false && v.notLaunchpadToken !== true && v.deployedAtMs && (v.insiderBoughtBps ?? 0) > 0) {
          const L = LAUNCHERS[v.launcher] ?? LAUNCHERS.UNKNOWN_BUNDLER;
          markers.push({
            id: `launch:${mint}`,
            timeSec: Math.floor(v.deployedAtMs / 1000),
            side: "buy",
            text: `${L.short} ${pctRound(v.insiderBoughtBps)}`,
            tooltip: `snitchx: ${L.label} launch bundle (${pctOf(v.insiderBoughtBps)}%)`,
            color: "#2b5cff",
          });
        }
        for (const d of recentDumps) {
          if (d.mint !== mint) continue;
          markers.push({
            id: d.id,
            timeSec: Math.floor(d.atMs / 1000),
            side: "sell",
            text: `DUMP -${pctRound(d.dropBps)}`,
            tooltip: `snitchx insider dump: -${pctOf(d.dropBps)}%`,
            color: "#ff4757",
          });
        }
      }
      root.dataset.sxChartPayload = JSON.stringify({
        enabled: Boolean(enabled && mint),
        mint,
        markers: markers.slice(-MAX_RECENT_DUMPS),
      });
      root.dispatchEvent(new Event("sx:chart-sync"));
    }

    /* ---------- Axiom adapter ---------- */

    function scanAxiomPulse() {
      const cards = document.querySelectorAll('div[role="row"][data-pulse-chain="sol"]:not([aria-busy="true"]) div[data-pulse-token-address]');
      for (const card of cards) {
        const mint = validAddr(card.getAttribute("data-pulse-token-address"));
        if (!mint) continue;
        queueLight(mint);
        const anchor = card.querySelector('[aria-label="Token Bubble Map Preview"]')?.parentElement
          || card.querySelector('[data-pulse-island-clearance="top"]');
        if (!anchor) continue;
        const dev = validAddr(card.getAttribute("data-sx-dev"));
        if (dev) queueWalletLookup(dev);
        const devShelf = dev ? shelfByPubkey.get(dev) ?? null : null;
        const devKol = dev ? kolByPubkey.get(dev) ?? null : null;
        const spec = buildCoinPillSpec(mint, lightGet(mint), { compact: false, pulse: true, devShelf });
        upsertCoinPill(anchor, "pulse-coin", spec, { prepend: true });
        upsertWalletTag(anchor, "pulse-kol-dev", devKol ? resolveWalletIntel(dev) : null, { mode: "icon", prepend: true });
      }
    }

    function scanAxiomCoinChrome() {
      if (isNonSolanaCoinPage("axiom")) return;
      const header = document.querySelector('div[class*="min-h-[calc(64px"]') || document.querySelector("[data-sx-axiom-header]");
      if (header) {
        // Real Axiom header wraps its horizontal strip in an overflow-x-auto child; place coin-header right after the token identity block inside it so stats are never clipped.
        let scrollStrip = null;
        for (let i = 0; i < header.children.length; i++) {
          if (String(header.children[i].className || "").includes("overflow-x-auto")) {
            scrollStrip = header.children[i];
            break;
          }
        }
        const stripInner = scrollStrip?.firstElementChild && scrollStrip.firstElementChild.children?.length >= 2
          ? scrollStrip.firstElementChild
          : null;
        const target = stripInner || header;
        removeStaleSlot(header, "coin-header", target);
        upsertHeaderChip(target, target.firstElementChild);
      }

      const infoLinks = document.querySelectorAll('a[aria-label="View on Solscan"][href^="https://solscan.io/account/"], a[aria-label="View funding wallet on Solscan"][href^="https://solscan.io/account/"]');
      for (const a of infoLinks) {
        const pubkey = validAddr(String(a.getAttribute("href") ?? "").match(/\/account\/([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1]);
        const parent = a.parentElement;
        if (!pubkey || !parent) continue;
        if (pubkey === openState.mint) {
          upsertWalletTag(parent, "info-wallet", null);
          continue;
        }
        queueWalletLookup(pubkey);
        upsertWalletTag(parent, "info-wallet", resolveWalletIntel(pubkey), { mode: "icon", afterEl: a });
      }

      const secSample = document.querySelector('div[class*="h-[55px]"][class*="rounded-[4px]"]');
      if (secSample?.parentElement) {
        // Unwrap display:contents wrappers and place sec-summary full-width in the vertical Token Info stack instead of squeezing into the 2-col Tax%/Audit flex-row.
        let rowEl = secSample.parentElement;
        while (
          rowEl &&
          (rowEl.classList?.contains("contents") ||
            (typeof getComputedStyle === "function" && getComputedStyle(rowEl).display === "contents"))
        ) {
          rowEl = rowEl.parentElement;
        }
        const rowIsHorizontal = Boolean(
          rowEl &&
            (String(rowEl.className || "").includes("flex-row") ||
              (typeof getComputedStyle === "function" && getComputedStyle(rowEl).flexDirection === "row")),
        );
        const stackEl = rowIsHorizontal && rowEl.parentElement && (
          String(rowEl.parentElement.className || "").includes("flex-col") ||
          (typeof getComputedStyle === "function" && getComputedStyle(rowEl.parentElement).flexDirection === "column")
        )
          ? rowEl.parentElement
          : null;
        if (stackEl) {
          removeStaleSlot(stackEl, "sec-summary", stackEl);
          upsertSecurityCard(stackEl, { beforeEl: rowEl, fullWidth: true });
        } else {
          upsertSecurityCard(rowEl || secSample.parentElement);
        }
      }

      const multiParents = new Map();
      for (const a of document.querySelectorAll('a[href^="/token/"], a[href^="https://axiom.trade/token/"]')) {
        if (header && header.contains(a)) continue;
        if (a.closest?.("[data-pulse-token-address]")) continue;
        const mint = validAddr(String(a.getAttribute("href") ?? "").match(/\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1]);
        if (!mint || !a.parentElement) continue;
        queueLight(mint);
        const parent = a.parentElement;
        const list = multiParents.get(parent) ?? [];
        list.push({ a, mint });
        multiParents.set(parent, list);
      }
      for (const [parent, entries] of multiParents.entries()) {
        const single = entries.length === 1;
        const activeSlots = new Set();
        for (const { a, mint } of entries) {
          const slot = single ? "link-coin" : `ticker-coin-${mint}`;
          activeSlots.add(slot);
          const spec = buildCoinPillSpec(mint, lightGet(mint), { compact: true });
          upsertCoinPill(parent, slot, spec, { afterEl: a });
        }
        for (const ch of [...parent.children]) {
          const sl = ch.getAttribute?.("data-sx-slot") || "";
          if (sl.startsWith("ticker-coin-") && !activeSlots.has(sl)) ch.remove();
        }
      }
    }

    function scanAxiomTablesAndModal() {
      if (isNonSolanaCoinPage("axiom")) return;
      for (const row of document.querySelectorAll("div[data-layout][data-maker-address]")) {
        const wallet = validAddr(row.getAttribute("data-maker-address"));
        if (wallet) queueWalletLookup(wallet);
        const intel = resolveWalletIntel(wallet);
        const compact = row.getAttribute("data-layout") === "compact";
        const isSell = isAxiomTradeSell(row);
        const isDump = Boolean(intel?.attributed && isSell);
        if (compact) {
          const inner = findAxiomTradeInnerRow(row);
          let col4 = null;
          if (inner?.children) {
            for (let i = 0; i < inner.children.length; i++) {
              if (inner.children[i].style?.order === "4") { col4 = inner.children[i]; break; }
            }
          }
          let badgeRail = null;
          if (col4?.children) {
            for (let i = 0; i < col4.children.length; i++) {
              if (col4.children[i].style?.order === "1") { badgeRail = col4.children[i]; break; }
            }
          }
          if (badgeRail) {
            // Place inside Axiom's native right-aligned badge rail (order:1 inside col4) so it sits cleanly before Age, protected by Axiom's clip-path, with zero overlap on Trader/KOL avatars or filter icon.
            removeStaleSlot(row, "trade-wallet", badgeRail);
            upsertWalletTag(badgeRail, "trade-wallet", intel, { mode: "icon", dump: isDump, axiomCompact: true });
          } else {
            const filterIcon = row.querySelector('i[class*="ri-filter"], button[aria-label*="Filter"]');
            const btn = row.querySelector('button[data-action="open-trader"]');
            const iconRail = filterIcon?.parentElement && filterIcon.parentElement !== row ? filterIcon.parentElement : null;
            if (iconRail) {
              upsertWalletTag(iconRail, "trade-wallet", intel, { mode: "icon", dump: isDump, prepend: true });
            } else {
              const cell = btn?.parentElement || row;
              upsertWalletTag(cell, "trade-wallet", intel, { mode: "icon", dump: isDump, afterEl: btn });
            }
          }
        } else {
          let cell = row.querySelector('div[class*="min-w-[256px]"]');
          if (!cell) {
            const inner = findAxiomTradeInnerRow(row);
            const list = inner?.children || row.children;
            for (let i = 0; i < list.length; i++) if (list[i].style?.order === "6") { cell = list[i]; break; }
          }
          upsertWalletTag(cell || row, "trade-wallet", intel, { mode: "icon", dump: isDump, prepend: true });
        }
        setRowAccent(row, intel ? (isDump ? "dump" : intel.tone) : null);
      }

      for (const scroller of document.querySelectorAll("div.scroll-gutter-stable")) {
        for (const row of scroller.querySelectorAll('div[style*="height: 48px"], div[style*="height:48px"]')) {
          if (row.style.position !== "absolute") continue;
          if (row.querySelector('a[href*="/token/"]')) continue;
          const isLp = row.getAttribute("data-sx-lp") === "1";
          const wallet = isLp ? null : validAddr(row.getAttribute("data-sx-wallet"));
          if (wallet) queueWalletLookup(wallet);
          const intel = resolveWalletIntel(wallet);
          const col1 = row.querySelector('div[class*="min-w-[240px]"]');
          const isRealAxiomCol1 = Boolean(
            col1 &&
              (String(col1.className || "").includes("overflow-x-clip") ||
                col1.querySelector('i[class*="ri-filter"], button[aria-label="Open in Solscan"]')),
          );
          if (isRealAxiomCol1) {
            // Render row-wallet on a dedicated Line-2 subline directly under the wallet name inside the 48px cell so Top Traders / Early Buyers / Holders never clip past the 240px boundary or crush names.
            removeStaleSlot(col1, "row-wallet", col1);
            setRowStacked(col1, Boolean(intel));
            upsertWalletTag(col1, "row-wallet", intel, { mode: "row", axiomSubline: true });
          } else {
            const anchor = col1?.querySelector('div[class*="shrink-0"][class*="items-center"]')
              || col1
              || row.firstElementChild;
            upsertWalletTag(anchor, "row-wallet", intel, { mode: "row" });
          }
          setRowAccent(row, intel ? intel.tone : null);
        }
      }

      for (const modal of document.querySelectorAll("div.global-modal-overlay")) {
        const wallet = validAddr(modal.getAttribute("data-sx-modal-wallet"));
        const hdr = modal.querySelector('div[class*="h-[44px]"]') || modal.querySelector('button[class*="group/address"]')?.parentElement;
        if (!hdr) continue;
        if (wallet) maybeLookupModalWallet(wallet);
        const addrBtn = hdr.querySelector('button[class*="group/address"]');
        const leftGroup = addrBtn && addrBtn.parentElement !== hdr && String(hdr.className || "").includes("justify-between")
          ? directChildOf(hdr, addrBtn)
          : null;
        const target = leftGroup || hdr;
        removeStaleSlot(hdr, "modal-wallet", target);
        upsertWalletTag(target, "modal-wallet", resolveWalletIntel(wallet), {
          mode: "modal",
          afterEl: addrBtn && addrBtn.parentElement === target ? addrBtn : null,
        });
      }
    }

    function clearCoinPageChrome() {
      const coinSlots = [
        "coin-header",
        "chart-strip",
        "holders-summary",
        "sec-summary",
        "info-wallet",
        "da-wallet",
        "row-wallet",
        "trade-wallet",
        "modal-wallet",
      ];
      for (const slot of coinSlots) {
        for (const el of document.querySelectorAll(`[data-sx-slot="${slot}"]`)) el.remove();
      }
      for (const el of document.querySelectorAll("[data-sx-accent]")) el.removeAttribute("data-sx-accent");
      for (const el of document.querySelectorAll("[data-sx-row-stacked]")) el.removeAttribute("data-sx-row-stacked");
    }

    function scanAxiom() {
      scanAxiomPulse();
      if (isNonSolanaCoinPage("axiom")) {
        clearCoinPageChrome();
        return;
      }
      scanAxiomCoinChrome();
      scanAxiomTablesAndModal();
      upsertChartOverlay();
    }

    /* ---------- Terminal (Padre) adapter ---------- */

    function scanTerminalTrenches() {
      for (const item of document.querySelectorAll('span[data-trenches-item^="SOLANA:"]')) {
        const attr = item.getAttribute("data-trenches-item") || "";
        const mint = validAddr(attr.match(/^SOLANA:([1-9A-HJ-NP-Za-km-z]{32,44})-/)?.[1]);
        if (!mint) continue;
        queueLight(mint);
        const anchor = item.querySelector('div[role="group"][aria-label="Audit"]');
        if (!anchor) continue;
        const dev = validAddr(item.getAttribute("data-sx-dev"));
        const funder = validAddr(item.getAttribute("data-sx-funder"));
        if (dev) queueWalletLookup(dev);
        if (funder) queueWalletLookup(funder);
        const devShelf = (dev && shelfByPubkey.get(dev)) || (funder && shelfByPubkey.get(funder)) || null;
        const kolDevAddr = (dev && kolByPubkey.has(dev) ? dev : null) || (funder && kolByPubkey.has(funder) ? funder : null);
        const spec = buildCoinPillSpec(mint, lightGet(mint), { compact: false, devShelf });
        upsertCoinPill(anchor, "trenches-coin", spec, { prepend: true });
        upsertWalletTag(anchor, "trenches-kol-dev", kolDevAddr ? resolveWalletIntel(kolDevAddr) : null, { mode: "icon", prepend: true });
      }
    }

    function scanTerminalCoinChrome() {
      if (isNonSolanaCoinPage("terminal")) return;
      const tokenInfo = document.querySelector('div[data-testid="token-info"]');
      const bar = tokenInfo?.closest("div[data-horizontal-scroll-container]") || tokenInfo?.parentElement;
      if (bar) upsertHeaderChip(bar, tokenInfo);

      for (const sec of document.querySelectorAll('[data-slot="section-collapsible"]')) {
        for (const a of sec.querySelectorAll('a[href^="https://solscan.io/account/"]')) {
          const pubkey = validAddr(String(a.getAttribute("href") ?? "").match(/\/account\/([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1]);
          if (pubkey && a.parentElement) {
            queueWalletLookup(pubkey);
            upsertWalletTag(a.parentElement, "info-wallet", resolveWalletIntel(pubkey), { mode: "icon", afterEl: a });
          }
        }
        for (const daEl of sec.querySelectorAll("[data-sx-dev]")) {
          const dev = validAddr(daEl.getAttribute("data-sx-dev"));
          if (dev && daEl.parentElement) {
            queueWalletLookup(dev);
            upsertWalletTag(daEl.parentElement, "da-wallet", resolveWalletIntel(dev), { mode: "icon", afterEl: daEl });
          }
        }
        if ((sec.textContent || "").includes("Token Data")) {
          const body = sec.querySelector('[data-slot="collapsible-content"]')
            || (sec.children.length > 1 ? sec.lastElementChild : null);
          if (body) upsertSecurityCard(body);
        }
      }

      for (const img of document.querySelectorAll('img[src*="thumbnails.padre.gg/SOLANA-"]')) {
        if (img.closest('div[data-testid="token-info"]') || img.closest('span[data-trenches-item]')) continue;
        const row = img.closest('div[role="button"]');
        if (!row) continue;
        const mint = validAddr(String(img.getAttribute("src") ?? "").match(/SOLANA-([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1]);
        if (!mint) continue;
        queueLight(mint);
        const copySpan = row.querySelector('span[aria-label="Copy address"]');
        const container = copySpan?.parentElement || row.firstElementChild || row;
        const spec = buildCoinPillSpec(mint, lightGet(mint), { compact: true });
        upsertCoinPill(container, "dev-coin", spec, { afterEl: copySpan });
      }
    }

    function scanTerminalTablesAndModal() {
      if (isNonSolanaCoinPage("terminal")) return;
      const tradesList = document.querySelector('div[data-testid="virtualized-trades-list"]');
      if (tradesList) {
        for (const row of tradesList.querySelectorAll('div[data-trade-shell="true"][data-index]')) {
          const wallet = validAddr(row.getAttribute("data-sx-wallet"));
          if (wallet) queueWalletLookup(wallet);
          const intel = resolveWalletIntel(wallet);
          const isDump = Boolean(intel?.attributed && row.getAttribute("data-sx-side") === "sell");
          const anchor = row.querySelector('[class*="_makerGroupPanel_"]') || row.querySelector('[class*="_makerCell_"]') || row;
          upsertWalletTag(anchor, "trade-wallet", intel, { mode: "icon", dump: isDump, prepend: true });
          setRowAccent(row, intel ? (isDump ? "dump" : intel.tone) : null);
        }
      }

      for (const row of document.querySelectorAll('div[style*="height: 48px"], div[style*="height:48px"]')) {
        if (row.style.position !== "absolute") continue;
        if (row.querySelector('img[src*="thumbnails.padre.gg/SOLANA-"]')) continue;
        const link = row.querySelector('a[aria-label="Open in Solscan"][href^="https://solscan.io/account/"]');
        const domWallet = link ? validAddr(String(link.getAttribute("href") ?? "").match(/\/account\/([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1]) : null;
        const isLp = !domWallet && row.getAttribute("data-sx-lp") === "1";
        const wallet = domWallet || (isLp ? null : validAddr(row.getAttribute("data-sx-wallet")));
        if (!link && !wallet && !isLp) continue;
        if (wallet) queueWalletLookup(wallet);
        const intel = resolveWalletIntel(wallet);
        const primary = row.querySelector('[class*="_primary_"]');
        const cell = primary?.parentElement || row.firstElementChild || row;
        upsertWalletTag(cell, "row-wallet", intel, { mode: "row", afterEl: primary });
        setRowAccent(row, intel ? intel.tone : null);
      }

      const dialog = document.querySelector('div[role="dialog"][aria-label="Wallet overview"]');
      if (dialog) {
        const link = dialog.querySelector('a[href^="https://solscan.io/account/"]');
        const wallet = validAddr(String(link?.getAttribute("href") ?? "").match(/\/account\/([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1]);
        if (wallet) maybeLookupModalWallet(wallet);
        const hdr = dialog.querySelector('div[style*="max-height: 36px"], div[style*="height: 26px"]') || dialog.firstElementChild;
        if (hdr) upsertWalletTag(hdr, "modal-wallet", resolveWalletIntel(wallet), { mode: "modal" });
      }
    }

    function scanTerminal() {
      scanTerminalTrenches();
      if (isNonSolanaCoinPage("terminal")) {
        clearCoinPageChrome();
        return;
      }
      scanTerminalCoinChrome();
      scanTerminalTablesAndModal();
      upsertChartOverlay();
    }

    /* ---------- Lifecycle & scheduling ---------- */

    function ensureStyle() {
      if (document.getElementById(STYLE_ID)) return;
      const st = document.createElement("style");
      st.id = STYLE_ID;
      st.setAttribute("data-sx-ui", "1");
      st.textContent = INLINE_CSS;
      (document.head || document.documentElement).appendChild(st);
    }

    function teardownDom() {
      for (const el of document.querySelectorAll('[data-sx-ui="1"]')) el.remove();
      for (const el of document.querySelectorAll("[data-sx-accent]")) el.removeAttribute("data-sx-accent");
      for (const el of document.querySelectorAll("[data-sx-row-stacked]")) el.removeAttribute("data-sx-row-stacked");
      syncChartMarkers();
    }

    function handleLiveMarketEvent() {
      if (!enabled || disposed || !currentSite()) return;
      const raw = document.documentElement?.dataset?.sxLiveMarket;
      if (!raw || raw.length > MAX_LIVE_MARKET_BYTES) return;
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch { return; }
      if (!parsed || !validAddr(parsed.mint)) return;
      if (openState.mint && parsed.mint !== openState.mint) return;
      const prevHolders = liveMarket.mint === parsed.mint ? liveMarket.holders : Object.create(null);
      const nextHolders = Object.assign(Object.create(null), prevHolders);
      if (parsed.holders && typeof parsed.holders === "object") {
        for (const [k, v] of Object.entries(parsed.holders)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype" || !v || typeof v !== "object") continue;
          const rem = typeof v.remainingBps === "number" && Number.isFinite(v.remainingBps) && v.remainingBps >= 0 && v.remainingBps <= 10_000
            ? Math.round(v.remainingBps)
            : undefined;
          nextHolders[k] = rem !== undefined ? { ...v, remainingBps: rem } : { ...v, remainingBps: undefined };
        }
      }
      const mcUsd = typeof parsed.marketCapUsd === "number" && Number.isFinite(parsed.marketCapUsd) && parsed.marketCapUsd >= 0
        ? parsed.marketCapUsd
        : null;
      const mcSol = typeof parsed.marketCapSol === "number" && Number.isFinite(parsed.marketCapSol) && parsed.marketCapSol >= 0
        ? parsed.marketCapSol
        : null;
      liveMarket = {
        mint: parsed.mint,
        marketCapUsd: mcUsd ?? liveMarket.marketCapUsd ?? null,
        marketCapSol: mcSol ?? liveMarket.marketCapSol ?? null,
        holders: nextHolders,
      };
      let changedWallet = false;
      // While our exit watch runs, the wallet list keeps the balances we read from chain.
      if (openState.full?.mint === parsed.mint && Array.isArray(openState.full.wallets) && !chainBalancesLive()) {
        let sumRem = 0;
        let touched = false;
        const nextWallets = openState.full.wallets.map((w) => {
          const h = Object.hasOwn(liveMarket.holders, w.pubkey) ? liveMarket.holders[w.pubkey] : null;
          if (h && typeof h.remainingBps === "number" && h.remainingBps !== w.remainingBps) {
            touched = true;
            const upd = { ...w, remainingBps: h.remainingBps, boughtBps: Math.max(w.boughtBps ?? 0, h.remainingBps) };
            attributedByPubkey.set(w.pubkey, upd);
            sumRem += upd.remainingBps;
            return upd;
          }
          sumRem += w.remainingBps ?? 0;
          return w;
        });
        if (touched) {
          changedWallet = true;
          openState.full = {
            ...openState.full,
            wallets: nextWallets,
            insiderBoughtBps: Math.max(openState.full.insiderBoughtBps ?? 0, Math.min(10_000, sumRem)),
            insiderRemainingBps: Math.min(10_000, sumRem),
          };
        }
      }
      onLiveMarket(liveMarket);
      if (changedWallet || liveMarket.marketCapUsd || liveMarket.marketCapSol) {
        scheduleScan();
      }
    }

    function disconnectObservers() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (scrollBound) {
        window.removeEventListener("scroll", scheduleScan, true);
        scrollBound = false;
      }
      if (liveMarketBound) {
        document.documentElement?.removeEventListener("sx:live-market", handleLiveMarketEvent);
        liveMarketBound = false;
      }
      clearTimeout(scanTimer);
      scanTimer = 0;
      clearTimeout(batchTimer);
      batchTimer = 0;
      clearTimeout(repollTimer);
      repollTimer = 0;
      repollDueAt = 0;
      clearTimeout(walletBatchTimer);
      walletBatchTimer = 0;
      clearTimeout(chartDumpExpiryTimer);
      chartDumpExpiryTimer = 0;
      if (scanRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(scanRaf);
      scanRaf = 0;
    }

    function attachObservers() {
      if (!enabled || disposed || !currentSite()) return;
      if (!observer && typeof MutationObserver !== "undefined") {
        const target = document.body || document.documentElement;
        if (target) {
          observer = new MutationObserver((records) => {
            for (let i = 0; i < records.length; i++) {
              const r = records[i];
              if (r.type === "attributes") {
                if (!isSnitchxNode(r.target)) { scheduleScan(); return; }
                continue;
              }
              for (const n of r.addedNodes) {
                if (isRelevantDomNode(n)) { scheduleScan(); return; }
              }
              for (const n of r.removedNodes) {
                if (isRelevantDomNode(n)) { scheduleScan(); return; }
              }
            }
          });
          observer.observe(target, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["data-pulse-token-address", "data-trenches-item", "data-maker-address", "data-index", "aria-busy"],
          });
        }
      }
      if (!scrollBound && typeof window !== "undefined" && window.addEventListener) {
        window.addEventListener("scroll", scheduleScan, { passive: true, capture: true });
        scrollBound = true;
      }
      if (!liveMarketBound && document.documentElement?.addEventListener) {
        document.documentElement.addEventListener("sx:live-market", handleLiveMarketEvent);
        liveMarketBound = true;
      }
    }

    function runScan() {
      scanRaf = 0;
      lastScanAt = Date.now();
      if (!enabled || disposed) return;
      const site = currentSite();
      if (!site) return;
      ensureStyle();
      document.documentElement?.dispatchEvent(new Event("sx:bridge-scan"));
      if (site === "axiom") scanAxiom();
      else if (site === "terminal") scanTerminal();
    }

    function scheduleScan() {
      if (!enabled || disposed) return;
      const now = Date.now();
      const wait = Math.max(0, SCAN_THROTTLE_MS - (now - lastScanAt));
      if (wait > 0) {
        if (!scanTimer) {
          scanTimer = setTimeout(() => {
            scanTimer = 0;
            scheduleScan();
          }, wait);
        }
        return;
      }
      if (scanRaf) return;
      if (typeof requestAnimationFrame === "function") {
        scanRaf = requestAnimationFrame(runScan);
      } else {
        scanRaf = setTimeout(runScan, 0);
      }
    }

    /* ---------- Public controller API ---------- */

    function applyHudState(next = {}) {
      const nextEnabled = next.enabled !== false;
      const wasEnabled = enabled;
      const wasSigned = openState.signed;
      enabled = nextEnabled;
      if (typeof next.solUsdPrice === "number" && next.solUsdPrice > 0) solUsdPrice = next.solUsdPrice;
      const nextMint = validAddr(next.mint) || null;
      if (nextMint !== openState.mint) {
        liveMarket = { mint: nextMint, marketCapUsd: null, marketCapSol: null, holders: {} };
      }
      const nextSigned = Boolean(next.signed);
      if (wasSigned && !nextSigned) {
        kolByPubkey.clear();
        shelfByPubkey.clear();
        queriedInlineWallets.clear();
        queriedModalWallets.clear();
        pendingWalletLookups.clear();
      }
      openState = {
        signed: nextSigned,
        paid: Boolean(next.paid),
        mint: nextMint,
        light: next.light ?? null,
        full: next.full ?? null,
      };
      attributedByPubkey = new Map();
      if (Array.isArray(openState.full?.wallets)) {
        for (const w of openState.full.wallets) {
          if (validAddr(w?.pubkey)) attributedByPubkey.set(w.pubkey, w);
        }
      }
      sniperByPubkey = new Map();
      if (Array.isArray(openState.full?.snipers)) {
        for (const sn of openState.full.snipers) {
          if (validAddr(sn?.pubkey) && !attributedByPubkey.has(sn.pubkey)) sniperByPubkey.set(sn.pubkey, sn);
        }
      }
      if (openState.full?.mint) lightSet(openState.full.mint, openState.full, { exact: true });
      else if (openState.light?.mint) lightSet(openState.light.mint, openState.light, { exact: true });

      if (!enabled) {
        disconnectObservers();
        if (wasEnabled) teardownDom();
        return;
      }
      attachObservers();
      scheduleScan();
      syncChartMarkers();
    }

    function ingestLightItems(items, nextSolUsd) {
      if (typeof nextSolUsd === "number" && nextSolUsd > 0) solUsdPrice = nextSolUsd;
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!validAddr(item?.mint)) continue;
        inFlightMints.delete(item.mint);
        lightSet(item.mint, item, { exact: true });
      }
      scheduleScan();
    }

    function ingestFeedCards(cards) {
      if (!Array.isArray(cards)) return;
      for (const c of cards) {
        if (!validAddr(c?.mint)) continue;
        const bought = Number(c.roundedClusterBoughtPct ?? 0) * 100;
        const rem = Number(c.roundedClusterRemainingPct ?? c.roundedClusterBoughtPct ?? 0) * 100;
        lightSet(c.mint, {
          mint: c.mint,
          known: true,
          unrollPending: false,
          launcher: c.launcher,
          venue: c.venue,
          name: c.name ?? null,
          symbol: c.symbol ?? null,
          insiderBoughtBps: bought,
          insiderRemainingBps: rem,
          linkedWalletCount: parseBucketCount(c.coarseNodeCountBucket),
          flags: Array.isArray(c.flags) ? c.flags : [],
        }, { exact: false });
      }
      scheduleScan();
    }

    function ingestMintDelta(delta) {
      if (!validAddr(delta?.mint)) return;
      const prev = lightCache.get(delta.mint)?.item ?? null;
      const merged = {
        ...(prev ?? {}),
        mint: delta.mint,
        known: true,
        unrollPending: delta.coverage === "retry_pending",
        ...(delta.name !== undefined ? { name: delta.name } : {}),
        ...(delta.symbol !== undefined ? { symbol: delta.symbol } : {}),
        ...(delta.launcher !== undefined ? { launcher: delta.launcher } : {}),
        ...(delta.coverage !== undefined ? { coverage: delta.coverage } : {}),
        ...(typeof delta.insiderBoughtBps === "number" ? { insiderBoughtBps: delta.insiderBoughtBps } : {}),
        ...(typeof delta.insiderRemainingBps === "number" ? { insiderRemainingBps: delta.insiderRemainingBps } : {}),
        ...(typeof delta.linkedWalletCount === "number" ? { linkedWalletCount: delta.linkedWalletCount } : {}),
        ...(Array.isArray(delta.flags) ? { flags: delta.flags } : {}),
        ...(typeof delta.confidence === "number" ? { confidence: delta.confidence } : {}),
      };
      lightSet(delta.mint, merged, { exact: true });
      if (openState.mint === delta.mint) {
        if (openState.light?.mint === delta.mint) {
          openState.light = { ...openState.light, ...merged };
        }
        if (openState.full?.mint === delta.mint) {
          openState.full = {
            ...openState.full,
            ...(delta.launcher !== undefined ? { launcher: delta.launcher } : {}),
            ...(delta.coverage !== undefined ? { coverage: delta.coverage } : {}),
            ...(typeof delta.insiderBoughtBps === "number" ? { insiderBoughtBps: delta.insiderBoughtBps } : {}),
            ...(typeof delta.insiderRemainingBps === "number" ? { insiderRemainingBps: delta.insiderRemainingBps } : {}),
            ...(Array.isArray(delta.flags) ? { flags: delta.flags } : {}),
          };
        }
        if (Array.isArray(delta.topSellers)) {
          for (const s of delta.topSellers) {
            if (!validAddr(s?.pubkey)) continue;
            const existing = attributedByPubkey.get(s.pubkey);
            if (existing) {
              attributedByPubkey.set(s.pubkey, {
                ...existing,
                boughtBps: typeof s.boughtBps === "number" ? s.boughtBps : existing.boughtBps,
                remainingBps: typeof s.remainingBps === "number" ? s.remainingBps : existing.remainingBps,
              });
            }
          }
        }
        syncChartMarkers();
      }
      scheduleScan();
    }

    function ingestDump(dump) {
      if (!validAddr(dump?.mint)) return;
      const atMs = Number(dump.atMs) || Date.now();
      const dropBps = Number(dump.dropBps) || 0;
      const id = `dump:${dump.mint}:${atMs}:${dropBps}`;
      if (!recentDumps.some((d) => d.id === id)) {
        recentDumps.push({ id, mint: dump.mint, dropBps, atMs });
        if (recentDumps.length > MAX_RECENT_DUMPS) recentDumps.splice(0, recentDumps.length - MAX_RECENT_DUMPS);
      }
      scheduleScan();
      syncChartMarkers();
    }

    function ingestShelfWallets(items) {
      if (!Array.isArray(items)) return;
      for (const w of items) {
        if (validAddr(w?.pubkey)) mapSetLru(shelfByPubkey, w.pubkey, w, MAX_SHELF_CACHE);
      }
      scheduleScan();
    }

    function ingestKolWallets(items, apiBase, replace = false) {
      if (typeof apiBase === "string" && /^https?:\/\//i.test(apiBase)) {
        kolApiBase = apiBase.replace(/\/+$/, "");
      }
      if (!Array.isArray(items)) return;
      if (replace) kolByPubkey.clear();
      for (const k of items) {
        if (validAddr(k?.pubkey) && k?.kolSlug) {
          mapSetLru(kolByPubkey, k.pubkey, k, MAX_KOL_CACHE);
        }
      }
      scheduleScan();
    }

    function onRouteChange() {
      if (!enabled || disposed) return;
      scheduleScan();
      syncChartMarkers();
    }

    function dispose() {
      disposed = true;
      enabled = false;
      disconnectObservers();
      teardownDom();
    }

    attachObservers();
    scheduleScan();

    return {
      applyHudState,
      ingestLightItems,
      ingestFeedCards,
      ingestMintDelta,
      ingestDump,
      ingestShelfWallets,
      ingestKolWallets,
      onRouteChange,
      scanNow: runScan,
      flushBatchNow: flushBatch,
      flushWalletLookupBatchNow: flushWalletLookupBatch,
      resolveWalletIntel,
      dispose,
    };
  }

  globalThis.__snitchxCreateInline = createInline;
})();
