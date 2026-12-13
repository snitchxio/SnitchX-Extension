/*
 * MV3 service worker:
 *   1. Toolbar action (and Alt+Shift+X) toggles or injects the overlay on the active tab.
 *   2. Tab-scoped port broker ("sx-content" <-> "sx-hud") isolates HUD <-> content script
 *      traffic from the untrusted host page (no window.parent.postMessage('*', ...)).
 *   3. Single-process bgRefresh mutex serializes POST /v1/auth/refresh across all tabs so
 *      concurrent token rotations never trigger immediate rotated_token_reuse revocation.
 */

const SESSION_KEY = "sx.session";
const DEFAULT_REFRESH_WINDOW_MS = 24 * 3600 * 1000;
const MAX_QUEUED_PER_SIDE = 32;
const MAX_TRACKED_TABS = 256;
const DIRECT_HUD_FALLBACK_TYPES = new Set([
  "close", "mode",
  "dragstart", "dragmove", "dragend",
  "resizestart", "resizemove", "resizeend", "resizereset",
]);

// Bounded per-tab broker map (evicted on port disconnect & tab close, max 256 tabs cap)
const tabPorts = new Map(); // tabId -> { content, hud, toContent: [], toHud: [] }
let refreshInFlight = null;

function isHudSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const url = String(sender.url ?? "");
  if (!url) return false;
  const hudPrefix = chrome.runtime.getURL("hud/");
  const hudHtmlUrl = chrome.runtime.getURL("hud/hud.html");
  if (
    url.startsWith(hudPrefix) ||
    url === hudHtmlUrl ||
    url.startsWith(`${hudHtmlUrl}?`) ||
    url.startsWith(`${hudHtmlUrl}#`)
  ) {
    return true;
  }
  // Chrome 130+ use_dynamic_url: true serves hud/hud.html under a session-scoped GUID host;
  // sender.id === chrome.runtime.id guarantees the sender belongs strictly to this extension
  // while pathname /hud/ excludes content scripts running on https:// trading sites.
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "chrome-extension:" || parsed.protocol === "moz-extension:") &&
      parsed.pathname.startsWith("/hud/")
    );
  } catch (err) {
    void err;
    return false;
  }
}

function getOrCreateTabEntry(tabId) {
  let entry = tabPorts.get(tabId);
  if (!entry) {
    if (tabPorts.size >= MAX_TRACKED_TABS) {
      const oldest = tabPorts.keys().next().value;
      if (oldest !== undefined) tabPorts.delete(oldest);
    }
    entry = { content: null, hud: null, toContent: [], toHud: [] };
    tabPorts.set(tabId, entry);
  }
  return entry;
}

function safePost(port, msg) {
  if (!port) return false;
  try {
    port.postMessage(msg);
    return true;
  } catch (err) {
    void err;
    return false;
  }
}

function flushQueue(port, queue) {
  while (queue.length > 0) {
    const next = queue.shift();
    if (!safePost(port, next)) break;
  }
}

function cleanupTabIfEmpty(tabId) {
  const entry = tabPorts.get(tabId);
  if (entry && !entry.content && !entry.hud) tabPorts.delete(tabId);
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "sx-content" && port.name !== "sx-hud") return;
  const tabId = port.sender?.tab?.id;
  if (port.sender?.id !== chrome.runtime.id || typeof tabId !== "number") {
    try { port.disconnect(); } catch (err) { void err; }
    return;
  }
  if (port.name === "sx-hud" && !isHudSender(port.sender)) {
    try { port.disconnect(); } catch (err) { void err; }
    return;
  }
  if (port.name === "sx-content" && typeof port.sender?.frameId === "number" && port.sender.frameId !== 0) {
    try { port.disconnect(); } catch (err) { void err; }
    return;
  }

  const entry = getOrCreateTabEntry(tabId);
  const isHud = port.name === "sx-hud";
  if (isHud) {
    entry.hud = port;
    flushQueue(port, entry.toHud);
    if (!entry.content && typeof chrome.tabs?.sendMessage === "function") {
      chrome.tabs.sendMessage(tabId, { sx: "wakeBroker" }).catch((err) => { void err; });
    }
  } else {
    entry.content = port;
    flushQueue(port, entry.toContent);
  }

  port.onMessage.addListener((msg) => {
    const cur = tabPorts.get(tabId);
    if (!cur) return;
    const peer = isHud ? cur.content : cur.hud;
    const queue = isHud ? cur.toContent : cur.toHud;
    if (peer && safePost(peer, msg)) return;
    if (
      isHud &&
      DIRECT_HUD_FALLBACK_TYPES.has(msg?.sx) &&
      typeof chrome.tabs?.sendMessage === "function"
    ) {
      chrome.tabs.sendMessage(tabId, { sx: "hudFallback", payload: msg }).catch((err) => { void err; });
      return;
    }
    if (queue.length >= MAX_QUEUED_PER_SIDE) queue.shift();
    queue.push(msg);
  });

  port.onDisconnect.addListener(() => {
    const cur = tabPorts.get(tabId);
    if (!cur) return;
    if (isHud && cur.hud === port) cur.hud = null;
    if (!isHud && cur.content === port) cur.content = null;
    cleanupTabIfEmpty(tabId);
  });
});

chrome.tabs?.onRemoved?.addListener((tabId) => {
  tabPorts.delete(tabId);
});

const REFRESH_LOCK = "snitchx-hud-refresh";
const withExclusiveRefreshLock = (run) =>
  globalThis.navigator?.locks?.request
    ? globalThis.navigator.locks.request(REFRESH_LOCK, { mode: "exclusive" }, run)
    : run();

async function performBgRefresh(req) {
  const apiBase = typeof req?.apiBase === "string" && /^https?:\/\//i.test(req.apiBase) ? req.apiBase.replace(/\/+$/, "") : "";
  if (!apiBase) return { ok: false, status: 400, code: "invalid_request", message: "Missing API base URL" };
  const force = Boolean(req?.force);
  const windowMs = typeof req?.refreshWindowMs === "number" && req.refreshWindowMs > 0
    ? req.refreshWindowMs
    : DEFAULT_REFRESH_WINDOW_MS;
  const clientHeader = typeof req?.clientHeader === "string" && req.clientHeader ? req.clientHeader : "extension/0.1.0";

  return withExclusiveRefreshLock(async () => {
    const got = await chrome.storage.local.get(SESSION_KEY).catch(() => ({}));
    const cur = got[SESSION_KEY] ?? null;
    if (!cur?.accessToken || typeof cur.expiresAtMs !== "number" || cur.expiresAtMs <= Date.now()) {
      return { ok: true, session: null };
    }
    if (!force && cur.expiresAtMs - Date.now() > windowMs) {
      return { ok: true, session: cur };
    }

    let res;
    try {
      res = await fetch(`${apiBase}/v1/auth/refresh`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "x-snitchx-client": clientHeader,
          authorization: `Bearer ${cur.accessToken}`,
        },
      });
    } catch (err) {
      void err;
      return { ok: false, status: 0, code: "network", message: "Could not reach snitchx. Check your connection and try again." };
    }

    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      void err;
      data = null;
    }

    if (!res.ok) {
      const code = data?.error ?? `http_${res.status}`;
      const message = data?.message ?? "";
      if (res.status === 401) {
        const check = await chrome.storage.local.get(SESSION_KEY).catch(() => ({}));
        const stored = check[SESSION_KEY] ?? null;
        if (stored?.accessToken && stored.accessToken !== cur.accessToken) {
          return { ok: true, session: stored };
        }
        await chrome.storage.local.remove(SESSION_KEY).catch((err) => { void err; });
      }
      return { ok: false, status: res.status, code, message };
    }

    const next = { ...cur, ...data, via: "extension" };
    await chrome.storage.local.set({ [SESSION_KEY]: next }).catch((err) => { void err; });
    return { ok: true, session: next, rotated: true };
  });
}

function runSerializedRefresh(req) {
  const wantForce = Boolean(req?.force);
  if (refreshInFlight) {
    const active = refreshInFlight;
    if (wantForce && !active.force) {
      return active.promise.then((res) => {
        // If the preceding non-forced check did not rotate the token, honor this forced refresh.
        if (res?.ok && !res.rotated && res.session?.accessToken) {
          return runSerializedRefresh(req);
        }
        return res;
      });
    }
    return active.promise;
  }
  const entry = { force: wantForce, promise: null };
  entry.promise = performBgRefresh(req).finally(() => {
    if (refreshInFlight === entry) refreshInFlight = null;
  });
  refreshInFlight = entry;
  return entry.promise;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.sx !== "bgRefresh") return false;
  if (!isHudSender(sender)) {
    return false;
  }
  runSerializedRefresh(msg).then(sendResponse, (err) => {
    sendResponse({ ok: false, status: 0, code: "network", message: err?.message || "Refresh failed" });
  });
  return true;
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { sx: "toggle" });
  } catch (err) {
    void err;
    // No overlay on this tab yet: add it (it opens as it lands).
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["page-bridge.js"],
        world: "MAIN",
      }).catch((scriptErr) => { void scriptErr; });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["inline.js", "content.js"],
      });
    } catch (injectErr) {
      // chrome:// pages, the Web Store and the like do not take content scripts.
      void injectErr;
    }
  }
});
