/*
 * The extension HUD's live line: up to 4 concurrent WebSockets per browser
 * session (GET /v1/ws, Starter, Pro, and Apex) plus the public launch feed (streamed at
 * 250ms latency over WS via subscribe_deploys while live, falling back to 3s
 * HTTP polling of /public/deploys-live.json whenever WS is not live).
 *
 * Interface:
 *
 *   live.on("tick", ({ nowMs }) => ...)               once a second (server-aligned clock)
 *   live.on("mint_state_delta", (frame) => ...)       WsServerFrame for a tracked mint
 *   live.on("dump", ({ mint, dropBps, wallets, atMs }) => ...)
 *        a sudden large drop with attributed top seller wallets (topSellers)
 *   live.on("baton_alert", (frame) => ...)            pre-deploy pulse (Apex)
 *   live.on("snapshot", (PublicDeploysSnapshot) => ...)  every update of the launch feed
 *   live.on("deploy", (card) => ...)                  a PublicDeployCard new since the last update,
 *        with detectedAtMs added (generatedAtMs - ageSec)
 *   live.on("status", ({ state, reason }) => ...)     "off" | "connecting" | "live" | "retrying" | "locked"
 *
 *   live.track(item)   start streaming a mint unlocked today; returns its live state
 *                      { mint, insiderBoughtBps, insiderRemainingBps, flags, confidence, watchUntilMs, live }
 *   live.untrack(mint), live.state(mint), live.now(), live.status()
 *
 * Nothing here ever sends a wallet address anywhere but the API.
 */

const PING_MS = 25_000;
const FEED_MS = 3_000;
const DUMP_DROP_BPS = 250; // 2.5% of supply gone in one step reads as a dump
const MAX_TRACKED = 50;
const MAX_SEEN_MINTS = 2_000;
const MAX_LIVE_CARDS = 100;

export function createLive({ api, canStream }) {
  const listeners = new Map();
  const emit = (type, payload) => {
    for (const fn of [...(listeners.get(type) ?? [])]) {
      try { fn(payload); } catch (err) { console.error(`[live] ${type}`, err); }
    }
  };

  let offsetMs = 0; // server time - local time
  const now = () => Date.now() + offsetMs;

  /* ---------- Clock ---------- */
  const tickId = window.setInterval(() => emit("tick", { nowMs: now() }), 1000);

  /* ---------- Socket ---------- */
  let socket = null;
  let connecting = false;
  let state = canStream ? "connecting" : "locked";
  let retry = 0;
  let retryTimer = 0;
  let pingTimer = 0;
  let closed = false;
  let deploysSubscribed = false;
  // The server sends one deploys_snapshot per socket; a later re-subscribe on the same socket fetches its baseline over HTTP.
  let wsSnapshotSeen = false;
  let watchedLightMint = null;
  const tracked = new Map();
  const tabId = Math.random().toString(36).slice(2);
  const RELAYABLE_FRAMES = new Set(["mint_state_delta", "deploys_snapshot", "deploy_card", "baton_alert"]);
  let liveBus = null;
  try {
    if (typeof BroadcastChannel === "function") {
      liveBus = new BroadcastChannel("snitchx-live-bus");
      liveBus.onmessage = (ev) => {
        if (closed) return;
        const d = ev?.data;
        if (!d || d.tabId === tabId || !d.frame || !RELAYABLE_FRAMES.has(d.frame.type)) return;
        const myAcct = api.getSession()?.accountId ?? null;
        if (d.accountId && myAcct && d.accountId !== myAcct) return;
        // Only apply relayed WS frames when this tab's own WS is not currently live (prevents duplicate delivery).
        if (!socket || socket.readyState !== 1) {
          onFrame(d.frame, { fromRelay: true });
        }
      };
    }
  } catch (err) {
    void err;
    liveBus = null;
  }

  const setState = (s, reason) => {
    if (state === s) return;
    state = s;
    emit("status", { state, reason });
  };

  const TERMINAL_AUTH_CODES = new Set([
    "unauthorized",
    "invalid_session",
    "session_expired",
    "rotated_token_reuse",
    "account_suspended",
  ]);
  let sentToken = null;

  function send(frame) {
    if (state === "live" && socket?.readyState === 1) socket.send(JSON.stringify(frame));
  }

  async function connect() {
    if (closed || !canStream || connecting || socket) return;
    connecting = true;
    let s = null;
    try {
      s = (await api.ensureFreshSession?.().catch(() => api.getSession())) ?? api.getSession();
    } finally {
      connecting = false;
    }
    if (closed || !canStream || socket) return;
    if (!s) { setState("off", "signed_out"); syncFeed(); return; }
    setState(retry ? "retrying" : "connecting");
    // The token goes in the first frame, never the URL (URLs end up in logs).
    const ws = new WebSocket(api.WS_URL);
    socket = ws;
    sentToken = null;
    ws.addEventListener("open", async () => {
      const tok = typeof api.getFreshTokenLocked === "function"
        ? await api.getFreshTokenLocked().catch(() => api.getSession()?.accessToken ?? null)
        : (api.getSession()?.accessToken ?? s.accessToken);
      if (socket !== ws || ws.readyState !== 1) return;
      if (!tok) {
        closed = true;
        setState("off", "signed_out");
        syncFeed();
        try { ws.close(1000, "signed_out"); } catch { /* ignore */ }
        return;
      }
      sentToken = tok;
      ws.send(JSON.stringify({ type: "auth", token: tok }));
    });
    ws.addEventListener("message", (e) => {
      let frame;
      try { frame = JSON.parse(e.data); } catch { return; }
      onFrame(frame);
    });
    ws.addEventListener("close", (e) => {
      if (socket !== ws) return;
      socket = null;
      deploysSubscribed = false;
      window.clearInterval(pingTimer);
      if (closed) return;
      if (e.reason === "upgrade_required") { setState("locked", "upgrade_required"); syncFeed(); return; }
      if (e.reason === "plan_expired") { setState("locked", "plan_expired"); syncFeed(); return; }
      if (TERMINAL_AUTH_CODES.has(e.reason)) {
        const cur = api.getSession();
        if (!cur || !sentToken || cur.accessToken === sentToken) {
          closed = true;
          setState("off", e.reason);
          syncFeed();
          return;
        }
      }
      const wait = Math.min(30_000, 1000 * 2 ** retry) + Math.random() * 400;
      retry += 1;
      setState("retrying", e.reason || "closed");
      syncFeed();
      if (e.reason === "tab_limit_exceeded") {
        // 5th tab evicted the oldest socket: never rotate/refresh the shared session token.
        // If hidden, stay parked cleanly until visible (BroadcastChannel keeps this tab synced).
        if (document.hidden) {
          setState("off", "tab_limit_parked");
          return;
        }
        retryTimer = window.setTimeout(() => {
          if (!closed && !document.hidden) void connect();
        }, Math.max(5_000, wait));
        return;
      }
      // session_rotated: another tab rotated or the session changed; re-read/refresh via ensureFreshSession without double-rotating.
      retryTimer = window.setTimeout(async () => {
        if (e.reason === "session_rotated") await api.ensureFreshSession().catch(() => null);
        void connect();
      }, wait);
    });
  }

  function onOnline() {
    if (closed || !canStream) return;
    if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;
    window.clearTimeout(retryTimer);
    retryTimer = 0;
    retry = 0;
    void connect();
  }
  window.addEventListener("online", onOnline);

  function onFrame(f, { fromRelay = false } = {}) {
    if (!fromRelay && liveBus && RELAYABLE_FRAMES.has(f?.type)) {
      try {
        liveBus.postMessage({ tabId, accountId: api.getSession()?.accountId ?? null, frame: f });
      } catch (err) {
        void err;
      }
    }
    switch (f.type) {
      case "hello":
        retry = 0;
        offsetMs = (f.serverTimeMs ?? Date.now()) - Date.now();
        deploysSubscribed = false;
        wsSnapshotSeen = false;
        setState("live");
        window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => send({ type: "ping", clientTsMs: Date.now() }), PING_MS);
        const trackedMints = [...tracked.keys()];
        if (trackedMints.length > 0) send({ type: "subscribe_mints", mints: trackedMints });
        if (watchedLightMint) send({ type: "watch_light", mint: watchedLightMint });
        syncFeed();
        break;
      case "pong":
        offsetMs = f.serverTimeMs + (Date.now() - f.clientTsMs) / 2 - Date.now();
        break;
      case "mint_state_delta": {
        const st = tracked.get(f.mint);
        if (st) {
          const drop = st.insiderRemainingBps - f.insiderRemainingBps;
          const dropBps = f.dropBps ?? drop;
          Object.assign(st, {
            ...(f.name !== undefined ? { name: f.name } : {}),
            ...(f.symbol !== undefined ? { symbol: f.symbol } : {}),
            ...(f.launcher !== undefined ? { launcher: f.launcher } : {}),
            ...(f.coverage !== undefined ? { coverage: f.coverage } : {}),
            insiderBoughtBps: f.insiderBoughtBps,
            insiderRemainingBps: f.insiderRemainingBps,
            linkedWalletCount: f.linkedWalletCount,
            flags: [...(f.flags ?? [])],
            confidence: f.confidence,
            updatedAtMs: f.updatedAtMs,
          });
          emit("mint_state_delta", f);
          if (dropBps >= DUMP_DROP_BPS) {
            emit("dump", {
              mint: f.mint,
              dropBps,
              wallets: f.topSellers ?? [],
              atMs: f.updatedAtMs ?? now(),
            });
          }
        } else if (f.mint === watchedLightMint) {
          emit("mint_state_delta", f);
        }
        break;
      }
      case "account_plan_updated":
        emit("plan_updated", f);
        break;
      case "deploys_snapshot":
        if (!fromRelay) wsSnapshotSeen = true;
        if (f.snapshot) applySnapshot(f.snapshot);
        break;
      case "deploy_card":
        if (f.card) applyDeployCard(f.card);
        break;
      case "baton_alert":
        emit("baton_alert", f);
        break;
      case "session_rotated":
        // The close that follows reconnects.
        break;
      case "error":
        if (f.code === "upgrade_required") { setState("locked", f.code); syncFeed(); }
        else if (f.code === "mint_not_unlocked") emit("error", f);
        else if (TERMINAL_AUTH_CODES.has(f.code)) {
          const cur = api.getSession();
          if (!cur || !sentToken || cur.accessToken === sentToken) {
            closed = true;
            setState("off", f.code);
            syncFeed();
          }
        }
        else emit("error", f);
        break;
      default:
        break;
    }
  }

  /* ---------- Public launch feed ---------- */
  let feedTimer = 0;
  let feedAbort = null;
  let lastSnapshot = null;
  let primed = false;
  const seen = new Map(); // key -> { count, atMs }
  const seenMints = new Set(); // bounded to MAX_SEEN_MINTS
  const cardKey = (c) => `${c.deploySlotBucket}|${c.launcher}|${c.venue}`;

  function rememberMint(mint) {
    if (!mint) return;
    if (seenMints.has(mint)) return;
    if (seenMints.size >= MAX_SEEN_MINTS) {
      const oldest = seenMints.values().next().value;
      if (oldest !== undefined) seenMints.delete(oldest);
    }
    seenMints.add(mint);
  }

  function applySnapshot(snap) {
    const gen = snap.generatedAtMs ?? now();
    offsetMs = offsetMs || gen - Date.now();
    const cards = (snap.recentDeploys ?? []).map((c) => ({ ...c, detectedAtMs: gen - c.ageSec * 1000 }));
    lastSnapshot = { ...snap, recentDeploys: cards };
    emit("snapshot", lastSnapshot);
    const fresh = [];
    const groups = new Map();
    for (const c of cards) {
      if (c.mint) {
        if (!seenMints.has(c.mint)) {
          rememberMint(c.mint);
          fresh.push(c);
        }
      } else {
        const k = cardKey(c);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(c);
      }
    }
    for (const [k, group] of groups) {
      const before = seen.get(k)?.count ?? 0;
      if (group.length > before) {
        group.sort((a, b) => b.detectedAtMs - a.detectedAtMs);
        fresh.push(...group.slice(0, group.length - before));
        seen.set(k, { count: group.length, atMs: group[0].detectedAtMs });
      }
    }
    fresh.sort((a, b) => a.detectedAtMs - b.detectedAtMs);
    if (primed) for (const c of fresh) emit("deploy", c);
    primed = true;
    for (const [k, g] of seen) if (gen - g.atMs > 30 * 60_000) seen.delete(k);
  }

  function applyDeployCard(card) {
    const gen = now();
    const enriched = { ...card, detectedAtMs: gen - (card.ageSec ?? 0) * 1000 };
    const isNew = card.mint ? !seenMints.has(card.mint) : true;
    if (card.mint) rememberMint(card.mint);

    if (lastSnapshot) {
      const prevCards = lastSnapshot.recentDeploys ?? [];
      const nextCards = [enriched, ...prevCards.filter((c) => c.mint !== enriched.mint)].slice(0, MAX_LIVE_CARDS);
      const prevTotals = lastSnapshot.totals;
      const nextTotals = prevTotals && isNew
        ? {
            ...prevTotals,
            launchesLast5m: (prevTotals.launchesLast5m ?? 0) + 1,
            launchesLast1h: (prevTotals.launchesLast1h ?? 0) + 1,
            launchesLast24h: (prevTotals.launchesLast24h ?? 0) + 1,
            byLauncherLast24h: {
              ...(prevTotals.byLauncherLast24h ?? {}),
              [enriched.launcher]: ((prevTotals.byLauncherLast24h ?? {})[enriched.launcher] ?? 0) + 1,
            },
          }
        : prevTotals;
      lastSnapshot = {
        ...lastSnapshot,
        generatedAtMs: gen,
        totals: nextTotals,
        recentDeploys: nextCards,
      };
    } else {
      lastSnapshot = {
        seq: 0,
        generatedAtMs: gen,
        windowSec: 86_400,
        totals: {
          launchesLast5m: 1,
          launchesLast1h: 1,
          launchesLast24h: 1,
          bundledSharePctRounded: 100,
          byLauncherLast24h: { [enriched.launcher]: 1 },
        },
        recentDeploys: [enriched],
      };
    }
    emit("snapshot", lastSnapshot);
    if (isNew && primed) emit("deploy", enriched);
    primed = true;
  }

  async function pollFeed() {
    feedAbort?.abort();
    feedAbort = new AbortController();
    try {
      const snap = await api.deploysLive(feedAbort.signal);
      applySnapshot(snap);
    } catch (err) {
      if (err?.name !== "AbortError") emit("feed_error", err);
    }
  }

  function stopHttpFeed() {
    if (feedTimer) {
      window.clearInterval(feedTimer);
      feedTimer = 0;
    }
    feedAbort?.abort();
    feedAbort = null;
  }

  function syncFeed() {
    const wanted = (listeners.get("snapshot")?.size ?? 0) + (listeners.get("deploy")?.size ?? 0) > 0;
    const wsLive = Boolean(canStream && state === "live" && socket?.readyState === 1);

    if (!wanted) {
      stopHttpFeed();
      if (deploysSubscribed) {
        send({ type: "unsubscribe_deploys" });
        deploysSubscribed = false;
      }
      // The next listener starts fresh: its first snapshot is a baseline, not a burst of "new" launches.
      primed = false;
      seen.clear();
      seenMints.clear();
      return;
    }

    if (wsLive) {
      stopHttpFeed();
      if (!deploysSubscribed) {
        send({ type: "subscribe_deploys" });
        deploysSubscribed = true;
        if (wsSnapshotSeen) pollFeed();
      }
      return;
    }

    deploysSubscribed = false;
    if (!feedTimer) {
      pollFeed();
      feedTimer = window.setInterval(() => { if (!document.hidden) pollFeed(); }, FEED_MS);
    }
  }

  /* ---------- API ---------- */
  const live = {
    now,
    status: () => state,
    canStream: Boolean(canStream),
    lastSnapshot: () => lastSnapshot,
    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      if (type === "snapshot" || type === "deploy") syncFeed();
      return () => {
        listeners.get(type)?.delete(fn);
        if (type === "snapshot" || type === "deploy") syncFeed();
      };
    },
    /** Start streaming a mint unlocked today (a ScanFullVerdict or ScanLightItem). */
    track(item) {
      if (!item?.mint) return null;
      let st = tracked.get(item.mint);
      if (!st) {
        if (tracked.size >= MAX_TRACKED) return null;
        st = {
          mint: item.mint,
          launcher: item.launcher,
          insiderBoughtBps: item.insiderBoughtBps ?? 0,
          insiderRemainingBps: item.insiderRemainingBps ?? 0,
          flags: [...(item.flags ?? [])],
          confidence: item.confidence ?? 0,
          watchUntilMs: item.watchUntilMs ?? null,
          live: Boolean(canStream && (item.watchActive ?? true)),
        };
        tracked.set(item.mint, st);
        send({ type: "subscribe_mint", mint: item.mint });
      }
      return st;
    },
    untrack(mint) {
      if (tracked.delete(mint)) send({ type: "unsubscribe_mint", mint });
    },
    setWatchedLight(mint) {
      const next = typeof mint === "string" && mint.length > 0 ? mint : null;
      if (watchedLightMint === next) return;
      if (watchedLightMint) send({ type: "unwatch_light", mint: watchedLightMint });
      watchedLightMint = next;
      if (watchedLightMint) send({ type: "watch_light", mint: watchedLightMint });
    },
    state: (mint) => tracked.get(mint) ?? null,
    /** Reserved no-op focus hook. */
    focus() {},
    paused: () => false,
    dispose() {
      closed = true;
      window.removeEventListener("online", onOnline);
      window.clearInterval(tickId);
      window.clearInterval(pingTimer);
      window.clearTimeout(retryTimer);
      window.clearInterval(feedTimer);
      feedAbort?.abort();
      if (watchedLightMint) send({ type: "unwatch_light", mint: watchedLightMint });
      watchedLightMint = null;
      if (deploysSubscribed) send({ type: "unsubscribe_deploys" });
      deploysSubscribed = false;
      socket?.close(1000, "bye");
      try { liveBus?.close(); } catch (err) { void err; }
      liveBus = null;
      listeners.clear();
    },
  };

  if (canStream) void connect();
  return live;
}

/**
 * A page's view of the shared live line: the same calls, but every handler the
 * page registers is dropped when the page unmounts.
 */
export function scopedLive(live, onCleanup) {
  return {
    ...live,
    on(type, fn) {
      const off = live.on(type, fn);
      onCleanup(off);
      return off;
    },
  };
}
