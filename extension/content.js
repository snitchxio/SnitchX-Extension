/*
 * The snitchx overlay on a trading site.
 *
 * The HUD itself is an extension page (hud/hud.html) in an iframe inside a
 * closed shadow root, so the site's CSS and scripts never reach it and it
 * never reaches the site. All HUD <-> content messages flow over a tab-scoped
 * MV3 runtime port ("sx-content" <-> "sx-hud") brokered by background.js
 * (never window.parent.postMessage('*', ...)).
 */
(() => {
  if (window.__snitchxOverlay) {
    window.__snitchxOverlay.show();
    return;
  }
  for (const old of document.querySelectorAll("snitchx-hud")) old.remove();

  const SX_DEV_SIM = false; /*__SX_DEV_SIM__*/
  const HUD_URL = chrome.runtime.getURL("hud/hud.html");
  const W = 380;
  const DEFAULT_H = 560;
  const MIN_H = 340;
  const MAX_H = 1040;
  const PILL_H = 40;
  const EDGE = 12;
  const POS_KEY = "sx.overlay";
  const SETTINGS_KEY = "sx.settings";
  const TRADING = /(^|\.)(axiom\.trade|padre\.gg|tinyastro\.io|pump\.fun)$/;
  const onTradingSite = TRADING.test(location.hostname);

  /* ---------- the frame ---------- */
  const host = document.createElement("snitchx-hud");
  host.style.cssText = "all:initial;position:fixed;inset:0 auto auto 0;width:0;height:0;z-index:2147483646;";
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    iframe {
      position: fixed; top: 0; left: 0; width: ${W}px; height: ${DEFAULT_H}px; border: 0; margin: 0; padding: 0;
      border-radius: 10px; background: #08102f; color-scheme: dark;
      will-change: transform;
      transform: translate3d(0, 0, 0);
      box-shadow: 0 24px 60px -18px rgba(0, 2, 12, 0.85), 0 2px 8px rgba(0, 2, 12, 0.45);
      transition: height 0.22s cubic-bezier(0.2, 0.7, 0.2, 1), opacity 0.16s;
    }
    iframe[hidden] { display: none; }
    @media (prefers-reduced-motion: reduce) { iframe { transition: none; } }`;
  const frame = document.createElement("iframe");
  frame.src = HUD_URL;
  frame.title = "snitchx";
  frame.allow = "clipboard-write";
  frame.setAttribute("allowtransparency", "true");
  frame.hidden = true;
  root.append(style, frame);
  (document.body ?? document.documentElement).appendChild(host);

  const st = { x: null, y: null, h: DEFAULT_H, mode: "open", visible: false, ready: false };

  /* ---------- tab-scoped MV3 runtime broker ---------- */
  let brokerPort = null;
  let reconnectTimer = 0;

  function connectBroker() {
    if (brokerPort) return brokerPort;
    if (typeof chrome?.runtime?.connect !== "function") return null;
    try {
      const p = chrome.runtime.connect({ name: "sx-content" });
      brokerPort = p;
      p.onMessage.addListener((m) => handleHudMessage(m));
      p.onDisconnect.addListener(() => {
        if (brokerPort === p) brokerPort = null;
        if (!reconnectTimer) {
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = 0;
            connectBroker();
          }, 250);
        }
      });
      try { p.postMessage({ sx: "pingReady" }); } catch (err) { void err; }
      return p;
    } catch (err) {
      void err;
      return null;
    }
  }

  function sendViaBroker(msg) {
    const p = connectBroker();
    if (!p) return;
    try {
      p.postMessage(msg);
    } catch (err) {
      void err;
      brokerPort = null;
      const retry = connectBroker();
      if (retry) {
        try { retry.postMessage(msg); } catch (retryErr) { void retryErr; }
      }
    }
  }

  const clampOpenH = (rawH) => {
    const avail = Math.max(MIN_H, window.innerHeight - EDGE * 2);
    const target = Number.isFinite(rawH) ? rawH : DEFAULT_H;
    return Math.min(Math.max(MIN_H, Math.round(target)), Math.min(MAX_H, avail));
  };
  const frameH = () => (st.mode === "pill" ? PILL_H : clampOpenH(st.h));
  function place({ syncHud = true } = {}) {
    const h = frameH();
    const maxX = Math.max(EDGE, window.innerWidth - W - EDGE);
    if (st.x == null) st.x = maxX;
    if (st.y == null) st.y = 72;
    st.x = Math.min(Math.max(EDGE, st.x), maxX);
    // Keep the whole open window on screen; the bar may sit anywhere it fits.
    st.y = Math.min(Math.max(EDGE, st.y), Math.max(EDGE, window.innerHeight - h - EDGE));
    frame.style.transform = `translate3d(${Math.round(st.x)}px, ${Math.round(st.y)}px, 0)`;
    frame.style.height = `${h}px`;
    if (syncHud && st.ready) sendViaBroker({ sx: "pos", x: st.x, y: st.y });
  }
  const save = () => chrome.storage.local.set({ [POS_KEY]: { x: st.x, y: st.y, h: st.h, mode: st.mode } }).catch((err) => { void err; });
  const postRaw = (msg) => { if (st.ready) sendViaBroker(msg); };
  const post = (msg) => postRaw({ sx: "page", ...msg });

  /* ---------- inline page labeling bridge ---------- */
  const MAX_PENDING_BATCHES = 8;
  const pendingBatches = [];
  const pendingWalletBatches = [];
  const inline = typeof window.__snitchxCreateInline === "function"
    ? window.__snitchxCreateInline({
        onRequestLightBatch(mints) {
          if (!Array.isArray(mints) || !mints.length) return;
          if (st.ready) {
            postRaw({ sx: "inlineLightBatch", mints });
          } else {
            if (pendingBatches.length >= MAX_PENDING_BATCHES) pendingBatches.shift();
            pendingBatches.push(mints);
          }
        },
        onInspectMint(mint, opts) {
          show();
          if (st.mode === "pill") {
            st.mode = "open";
            place();
            save();
            postRaw({ sx: "mode", mode: "open" });
          }
          postRaw({ sx: "inlineInspectMint", mint, action: opts?.action ?? "inspect" });
        },
        onLookupWallet(pubkey) {
          if (st.ready && pubkey) postRaw({ sx: "inlineLookupWallet", pubkey });
        },
        onLookupWalletsBatch(pubkeys) {
          if (!Array.isArray(pubkeys) || !pubkeys.length) return;
          if (st.ready) {
            postRaw({ sx: "inlineLookupWalletsBatch", pubkeys });
          } else {
            if (pendingWalletBatches.length >= MAX_PENDING_BATCHES) pendingWalletBatches.shift();
            pendingWalletBatches.push(pubkeys);
          }
        },
        onLiveMarket(market) {
          if (st.ready && market) postRaw({ sx: "inlineLiveMarket", market });
        },
        getAssetUrl(path) {
          return chrome.runtime.getURL(path);
        },
      })
    : null;

  function show() {
    st.visible = true;
    // Appear at the saved size; only open ⇄ bar changes animate.
    frame.style.transition = "none";
    frame.hidden = false;
    place();
    void frame.offsetHeight;
    window.requestAnimationFrame(() => { frame.style.transition = ""; });
    sendPage(true);
  }
  function hide() {
    st.visible = false;
    frame.hidden = true;
  }

  /* ---------- which coin the page shows ---------- */
  const B58 = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;
  const FEED_PATH = /^\/(?:pulse|trenches)(?:\/|$)/i;
  const EXPLICIT_TOKEN_LINKS = [
    "solscan.io/token/", "pump.fun/coin/", "raydium.io/launchpad/token/",
    "birdeye.so/token/", "gmgn.ai/sol/token/", "rugcheck.xyz/tokens/",
  ].map((p) => `a[href*="${p}"]`).join(",");
  const FALLBACK_LINKS = [
    "solscan.io/account/", "pump.fun/", "dexscreener.com/solana/",
    "solana.fm/address/", "explorer.solana.com/address/", "bubblemaps.io/",
  ].map((p) => `a[href*="${p}"]`).join(",");
  const IGNORED_TITLE_SYMBOLS = new Set(["padre", "axiom", "terminal", "photon", "sol", "solana", "usd", "usdc"]);

  function activeHostName() {
    return (SX_DEV_SIM && document.documentElement?.dataset?.sxSimHost) || location.hostname;
  }

  function isNonSolanaCoinPage(hostName) {
    const h = String(hostName || "").toLowerCase();
    const pathname = String(location.pathname || "").toLowerCase();
    if (h === "axiom.trade" || h.endsWith(".axiom.trade")) {
      const m = /[?&]chain=([^&#]+)/i.exec(String(location.search || ""));
      const chain = m ? m[1].toLowerCase() : "";
      if (chain && chain !== "sol" && chain !== "solana") return true;
      if (/^\/(?:eth|ethereum|base|bnb|bsc|arb|arbitrum)\//.test(pathname)) return true;
    }
    if (h === "trade.padre.gg" || h.endsWith(".padre.gg")) {
      if (pathname.startsWith("/trade/") && !pathname.startsWith("/trade/solana/")) return true;
    }
    return false;
  }

  function collectTokenImages(scope, add) {
    if (!scope) return;
    for (const img of scope.querySelectorAll('img[src*="thumbnails.padre.gg/SOLANA-"]')) {
      const m = String(img.getAttribute("src") ?? "").match(/SOLANA-([1-9A-HJ-NP-Za-km-z]{32,44})/);
      if (m) add(m[1]);
    }
    for (const img of scope.querySelectorAll('img[src*="axiom-sol-v2.sfo3.cdn.digitaloceanspaces.com/"]')) {
      const m = String(img.getAttribute("src") ?? "").match(/\/([1-9A-HJ-NP-Za-km-z]{32,44})\.(?:webp|png|jpg|jpeg)/i);
      if (m) add(m[1]);
    }
  }

  function collectPageCandidates(hostName) {
    if (FEED_PATH.test(location.pathname) || isNonSolanaCoinPage(hostName)) {
      return { candidates: [], explicitMint: null };
    }
    const out = [];
    let explicitMint = null;
    const add = (a, isExplicit = false) => {
      if (!a) return;
      if (isExplicit && !explicitMint) explicitMint = a;
      if (!out.includes(a)) out.push(a);
    };
    // 1. Explicit mint in URL (/token/<mint> on Axiom Unified).
    const tokPath = location.pathname.match(/^\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:\/|$)/)?.[1];
    if (tokPath) add(tokPath, true);
    // 2. Explicit token-mint links & CDN images in Terminal/Axiom coin header first.
    if (document.body) {
      const termInfo = document.querySelector('div[data-testid="token-info"]');
      if (termInfo) {
        for (const a of termInfo.querySelectorAll(EXPLICIT_TOKEN_LINKS)) {
          for (const m of String(a.getAttribute("href") ?? "").matchAll(B58)) add(m[0], true);
        }
        collectTokenImages(termInfo, (a) => add(a, true));
      }
      const axiomHeader = document.querySelector('div[class*="min-h-[calc(64px"]') || document.querySelector("[data-sx-axiom-header]");
      if (axiomHeader) collectTokenImages(axiomHeader, (a) => add(a, true));
      for (const a of document.querySelectorAll(EXPLICIT_TOKEN_LINKS)) {
        for (const m of String(a.getAttribute("href") ?? "").matchAll(B58)) add(m[0], true);
        if (out.length >= 16) break;
      }
    }
    const hadExplicitMint = out.length > 0;
    // 3. Pair / address segments in URL (/trade/solana/<pair>, /meme/<pair>, etc.).
    for (const m of `${location.pathname} ${location.search} ${location.hash}`.matchAll(B58)) add(m[0]);
    // 4. Secondary explorer links only when no explicit mint was found (avoid scraping holder rows).
    if (!hadExplicitMint && document.body) {
      for (const a of document.querySelectorAll(FALLBACK_LINKS)) {
        for (const m of String(a.getAttribute("href") ?? "").matchAll(B58)) add(m[0]);
        if (out.length >= 16) break;
      }
    }
    return { candidates: out.slice(0, 16), explicitMint };
  }

  function isPlausibleSymbol(raw) {
    if (!raw || raw.length > 16) return false;
    if (/^\d+(?:[.,]\d+)?[KMBT%]?$/i.test(raw)) return false;
    if (IGNORED_TITLE_SYMBOLS.has(raw.toLowerCase())) return false;
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/.test(raw);
  }

  /** The coin's ticker from `<SYM> ↑ $42.5K | Axiom SOL`, `| Terminal`, `$SYM`, or `(SYM)` (ignoring $42.5K / (Padre)). */
  function pageSymbol() {
    const title = String(document.title || "").trim();
    const og = String(document.querySelector('meta[property="og:title"]')?.content ?? "").trim();
    const leading = title.match(/^[\s$]*([A-Za-z0-9][A-Za-z0-9._-]{0,15})\s*(?:[↑↓▲▼•·|/-]|\$\d)/);
    if (leading && isPlausibleSymbol(leading[1])) return leading[1];
    const cleaned = `${title} ${og}`.replace(/\|\s*(?:Axiom(?:\s+SOL)?|Terminal(?:\s*\(Padre\))?|Padre|Photon|pump\.fun)\b[^|]*/gi, " ");
    for (const m of cleaned.matchAll(/\$([A-Za-z0-9][A-Za-z0-9._-]{0,15})\b/g)) {
      if (isPlausibleSymbol(m[1])) return m[1];
    }
    for (const m of cleaned.matchAll(/\(([A-Za-z0-9][A-Za-z0-9._-]{0,15})\)/g)) {
      if (isPlausibleSymbol(m[1])) return m[1];
    }
    return null;
  }

  /* ---------- real user activation (gates the HUD's automatic unlocks) ---------- */
  // Read only in this isolated world: isTrusted and navigator.userActivation cannot be forged by the page.
  // It reaches the HUD over the extension's own runtime port, never via postMessage or a DOM attribute.
  let activationId = 0;
  let lastGestureAt = 0;
  let firstActivationSent = false;
  function onTrustedGesture(e) {
    if (e.isTrusted !== true) return;
    // Typing on the page is not consent to spend: only a pointer press or Enter/Space (button activation) counts.
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    activationId += 1;
    lastGestureAt = Date.now();
    if (!firstActivationSent && st.ready) {
      // The page loaded on a coin with no activation: this first real gesture may unlock that coin, once.
      // If the gesture navigates to another coin instead, that page change carries the activation itself.
      firstActivationSent = true;
      const id = activationId;
      const hrefAtGesture = location.href;
      window.setTimeout(() => {
        if (location.href === hrefAtGesture) postRaw({ sx: "pageActivation", activationId: id });
      }, 120);
    }
  }
  window.addEventListener("pointerdown", onTrustedGesture, { capture: true, passive: true });
  window.addEventListener("keydown", onTrustedGesture, { capture: true, passive: true });
  function userActivatedNow() {
    const ua = typeof navigator !== "undefined" ? navigator.userActivation : undefined;
    if (ua && typeof ua.isActive === "boolean") return ua.isActive && activationId > 0;
    return activationId > 0 && Date.now() - lastGestureAt < 5_000;
  }

  let lastHref = "";
  let lastSent = "";
  function sendPage(force = false) {
    const hostName = activeHostName();
    const { candidates: c, explicitMint } = collectPageCandidates(hostName);
    const symbol = c.length > 0 ? pageSymbol() : null;
    const key = `${hostName}|${location.href}|${explicitMint ?? ""}|${c.join(",")}|${symbol ?? ""}`;
    if (!force && key === lastSent) return;
    lastSent = key;
    post({
      host: hostName, url: location.href, candidates: c, explicitMint, symbol,
      userActivated: userActivatedNow(), activationId,
    });
  }

  let navTimers = [];
  function handleRouteCheck(titleUpdated = false) {
    if (location.href !== lastHref) {
      lastHref = location.href;
      for (const t of navTimers) window.clearTimeout(t);
      navTimers = [];
      inline?.onRouteChange?.();
      sendPage();
      navTimers.push(window.setTimeout(() => { sendPage(); inline?.onRouteChange?.(); }, 1500));
      navTimers.push(window.setTimeout(() => { sendPage(); inline?.onRouteChange?.(); }, 4000));
      return;
    }
    if (titleUpdated) sendPage();
    else sendPage(false);
  }
  if (window.navigation?.addEventListener) {
    window.navigation.addEventListener("navigatesuccess", () => handleRouteCheck());
  }
  window.addEventListener("popstate", () => handleRouteCheck());
  window.addEventListener("hashchange", () => handleRouteCheck());
  const titleEl = document.querySelector("title") || document.head;
  if (titleEl && typeof MutationObserver !== "undefined") {
    const titleObs = new MutationObserver(() => handleRouteCheck(true));
    titleObs.observe(titleEl, { childList: true, characterData: true, subtree: true });
  }
  // Lightweight 2000ms fallback for pushState transitions without Navigation API.
  window.setInterval(() => handleRouteCheck(), 2000);

  /* ---------- from the HUD (via background broker) ---------- */
  let dragOrigin = null;
  let drag = null;
  let dragRaf = 0;
  let resizeOriginH = null;
  let resizeH = null;
  let resizeRaf = 0;
  function handleHudMessage(m) {
    if (!m || typeof m !== "object") return;
    switch (m.sx) {
      case "ready":
        st.ready = true;
        sendViaBroker({ sx: "mode", mode: st.mode });
        sendViaBroker({ sx: "pos", x: st.x, y: st.y });
        sendPage(true);
        while (pendingBatches.length) {
          const mints = pendingBatches.shift();
          if (mints?.length) postRaw({ sx: "inlineLightBatch", mints });
        }
        while (pendingWalletBatches.length) {
          const pubkeys = pendingWalletBatches.shift();
          if (pubkeys?.length) postRaw({ sx: "inlineLookupWalletsBatch", pubkeys });
        }
        break;
      case "inlineState":
        inline?.applyHudState?.(m.state);
        break;
      case "inlineLightResult":
        inline?.ingestLightItems?.(m.items, m.solUsdPrice);
        break;
      case "inlineFeedCards":
        inline?.ingestFeedCards?.(m.cards);
        break;
      case "inlineMintDelta":
        inline?.ingestMintDelta?.(m.delta);
        break;
      case "inlineDump":
        inline?.ingestDump?.(m.dump);
        break;
      case "inlineShelfWallets":
        inline?.ingestShelfWallets?.(m.items);
        break;
      case "inlineKolWallets":
        inline?.ingestKolWallets?.(m.items, m.apiBase, Boolean(m.replace));
        break;
      case "mode":
        if (m.mode !== "open" && m.mode !== "pill") return;
        st.mode = m.mode;
        place();
        save();
        break;
      case "close":
        hide();
        break;
      case "dragstart":
        dragOrigin = {
          x: st.x ?? Math.max(EDGE, window.innerWidth - W - EDGE),
          y: st.y ?? 72,
        };
        drag = null;
        frame.style.transition = "none";
        break;
      case "dragmove": {
        if (!Number.isFinite(m.dx) || !Number.isFinite(m.dy)) return;
        if (!dragOrigin) {
          dragOrigin = {
            x: st.x ?? Math.max(EDGE, window.innerWidth - W - EDGE),
            y: st.y ?? 72,
          };
          frame.style.transition = "none";
        }
        drag = { x: dragOrigin.x + m.dx, y: dragOrigin.y + m.dy };
        if (!dragRaf) {
          dragRaf = window.requestAnimationFrame(() => {
            dragRaf = 0;
            if (!drag) return;
            st.x = drag.x;
            st.y = drag.y;
            place({ syncHud: false });
          });
        }
        break;
      }
      case "drag": {
        // Legacy fallback: never echo pos back mid-drag to avoid feedback oscillation.
        if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) return;
        drag = { x: m.x, y: m.y };
        if (!dragRaf) {
          dragRaf = window.requestAnimationFrame(() => {
            dragRaf = 0;
            if (!drag) return;
            st.x = drag.x;
            st.y = drag.y;
            place({ syncHud: false });
          });
        }
        break;
      }
      case "dragend":
        if (dragRaf) {
          window.cancelAnimationFrame(dragRaf);
          dragRaf = 0;
        }
        if (drag) {
          st.x = drag.x;
          st.y = drag.y;
        }
        drag = null;
        dragOrigin = null;
        frame.style.transition = "";
        place({ syncHud: true });
        save();
        break;
      case "resizestart":
        resizeOriginH = frameH();
        resizeH = null;
        frame.style.transition = "none";
        break;
      case "resizemove": {
        if (!Number.isFinite(m.dh) || st.mode === "pill") return;
        if (resizeOriginH == null) {
          resizeOriginH = frameH();
          frame.style.transition = "none";
        }
        const topY = st.y ?? 72;
        const maxFromTop = Math.max(MIN_H, Math.min(MAX_H, window.innerHeight - topY - EDGE));
        resizeH = Math.min(Math.max(MIN_H, Math.round(resizeOriginH + m.dh)), maxFromTop);
        if (!resizeRaf) {
          resizeRaf = window.requestAnimationFrame(() => {
            resizeRaf = 0;
            if (resizeH == null || st.mode === "pill") return;
            st.h = resizeH;
            frame.style.height = `${resizeH}px`;
          });
        }
        break;
      }
      case "resizeend":
        if (resizeRaf) {
          window.cancelAnimationFrame(resizeRaf);
          resizeRaf = 0;
        }
        if (resizeH != null) st.h = resizeH;
        resizeH = null;
        resizeOriginH = null;
        frame.style.transition = "";
        place({ syncHud: false });
        save();
        break;
      case "resizereset":
        if (resizeRaf) {
          window.cancelAnimationFrame(resizeRaf);
          resizeRaf = 0;
        }
        resizeH = null;
        resizeOriginH = null;
        st.h = DEFAULT_H;
        place({ syncHud: false });
        save();
        break;
      default:
        break;
    }
  }

  connectBroker();
  window.addEventListener("resize", () => { if (st.visible) place(); });

  /* ---------- from the toolbar button & MV3 fallback ---------- */
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.sx === "toggle") (st.visible ? hide : show)();
    else if (msg?.sx === "hudFallback" && msg.payload) handleHudMessage(msg.payload);
    else if (msg?.sx === "wakeBroker") {
      connectBroker();
      if (st.ready) sendPage(true);
    }
  });

  window.__snitchxOverlay = { show, hide, inline, refreshPage: () => { sendPage(true); inline?.onRouteChange?.(); } };

  /* ---------- start ---------- */
  Promise.all([
    chrome.storage.local.get(POS_KEY).catch(() => ({})),
    chrome.storage.sync.get(SETTINGS_KEY).catch(() => ({})),
  ]).then(([local, sync]) => {
    const saved = local?.[POS_KEY];
    const settings = { showOnSites: true, startPill: false, ...(sync?.[SETTINGS_KEY] ?? {}) };
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      st.x = saved.x;
      st.y = saved.y;
      if (Number.isFinite(saved.h)) st.h = clampOpenH(saved.h);
      st.mode = saved.mode === "pill" ? "pill" : "open";
    }
    if (settings.startPill) st.mode = "pill";
    lastHref = location.href;
    // On a trading site it opens by itself (unless turned off); anywhere else the toolbar button put it here.
    if (!onTradingSite || settings.showOnSites) show();
  });
})();
