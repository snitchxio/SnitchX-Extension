<p align="center">
  <a href="https://snitchx.io">
    <img src="./assets/banner.svg" alt="snitchx Chrome extension" width="100%" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/snitchxio/extension/releases/latest"><img src="https://img.shields.io/badge/release-v0.1.0-2B5CFF?style=flat-square&labelColor=0C1746" alt="Release v0.1.0" /></a>
  <img src="https://img.shields.io/badge/chrome-MV3%20(116%2B)-16286E?style=flat-square&labelColor=08102F" alt="Chrome MV3" />
  <img src="https://img.shields.io/badge/mode-read--only-36D399?style=flat-square&labelColor=08102F" alt="Read-Only" />
  <a href="https://snitchx.io"><img src="https://img.shields.io/badge/web-snitchx.io-4774FF?style=flat-square&labelColor=0C1746" alt="snitchx.io" /></a>
  <a href="https://x.com/snitchxio"><img src="https://img.shields.io/badge/X-%40snitchxio-0C1746?style=flat-square&labelColor=08102F" alt="@snitchxio on X" /></a>
</p>

<p align="center">
  Open-source Chrome extension for <strong><a href="https://snitchx.io">snitchx</a></strong>.<br/>
  See which launcher deployed a Solana token, which wallets belong to the insiders, and when they sell — directly inside your trading terminal.
</p>

---

## Install in Chrome (60 seconds)

1. Download **`snitchx-extension-v0.1.0.zip`** from the **[Latest Release](https://github.com/snitchxio/extension/releases/latest)** and extract it into a folder you keep (e.g. `Documents/snitchx-extension`).
2. Open **`chrome://extensions`** in Chrome, Brave, Arc, or Edge.
3. Turn on **Developer mode** (top right), click **Load unpacked**, and select the extracted folder (the one containing `manifest.json`).
4. Pin **snitchx** to your toolbar and press **`Alt + Shift + X`** (or click the icon) on any supported terminal.

> **Signing in:** Click the extension icon on any supported trading site to sign in with your `snitchx.io` email (6-digit code) or pair in one click from your account page on `snitchx.io`. Site and extension sessions are counted separately, so pairing the extension does not take away a website browser slot.

---

## What it does

- **Launcher attribution** — Identifies whether a launch is Organic or bundled by **Proxima**, **J7**, **BlockX**, **Rapid Launch**, **Uxento**, **Axiom**, or an unknown bundler, along with confidence, dev buy, bundle buy, and flags (pre-staged wallets, aged wallets, volume bots, repeat clusters, spoof attempts).
- **Live insider holdings & exit alerts** — Streams live remaining supply per insider wallet (`Bought / Sold / Left` in SOL and market cap), highlights sells in real time, and sends browser alerts when insiders dump a watched token.
- **Inline terminal labeling** — Badges coins in **Pulse / Trenches** feeds, labels insider, marketplace, and verified KOL wallets inside **Holders**, **Trades**, and wallet modals, and plots insider sell markers on the chart.
- **KOL & Marketplace wallet intel** — Dedicated **KOLs** and **Wallets** tabs inside the HUD with verified KOL main + side wallets and aged marketplace shelf lookup.
- **1-click tracker export** — Copy any token's insider wallets or filtered KOL/shelf lists in **Axiom** or **Terminal** wallet-tracker JSON format.

---

## Supported sites

| Site | Floating HUD | Inline Pulse / Trenches | Inline Holders, Trades & Modals | Chart Sell Markers |
|---|:---:|:---:|:---:|:---:|
| **Axiom** (`axiom.trade`) | Yes | Yes | Yes | Yes |
| **Terminal / Padre** (`trade.padre.gg`) | Yes | Yes | Yes | Yes |
| **Photon** (`photon-sol.tinyastro.io`) | Yes | — | — | — |
| **pump.fun** (`pump.fun`) | Yes | — | — | — |

---

## Security & permissions

This extension is **strictly read-only** and shipped completely unminified in every release ZIP so anyone can audit every file (`manifest.json`, `background.js`, `content.js`, `inline.js`, `page-bridge.js`, and `hud/*`) before loading it.

**What the extension NEVER does:**
- Never connects to Phantom, Solflare, Backpack, or any wallet provider.
- Never requests private keys, seed phrases, transaction signatures, or order execution.
- Never reads site cookies, `localStorage`, or auth headers from trading terminals.
- Never communicates over wildcard `window.postMessage("*", ...)`. The HUD runs in an isolated extension iframe inside a closed Shadow DOM and talks to content scripts exclusively through a tab-scoped MV3 runtime port brokered by `background.js`.

**Why each `manifest.json` permission is requested:**

| Permission | Purpose |
|---|---|
| `storage` | Persists your `snitchx.io` session token, preferences, and short-lived local read cache across tabs. |
| `activeTab` & `scripting` | Opens or toggles the HUD when you click the toolbar icon or press `Alt+Shift+X`. |
| `notifications` | Optional desktop alerts when insiders sell a coin you are watching. |
| `clipboardWrite` | One-click copy for wallet addresses and Axiom / Terminal tracker exports. |
| `https://snitchx.io/*` | Connects strictly to the official SnitchX API and WebSocket endpoint. |

See [SECURITY.md](./SECURITY.md) for the full security model and vulnerability disclosure process.

---

## Verify your download

Every release publishes a `.sha256` checksum alongside the ZIP archive.

**macOS / Linux:**
```bash
shasum -a 256 snitchx-extension-v0.1.0.zip
```

**Windows (PowerShell):**
```powershell
Get-FileHash .\snitchx-extension-v0.1.0.zip -Algorithm SHA256
```

Compare the output against `snitchx-extension-v0.1.0.zip.sha256` on the release page.

---

## Updating

Unpacked extensions do not auto-update until Chrome Web Store listing goes live:

1. Download the new release ZIP from **[Releases](https://github.com/snitchxio/extension/releases/latest)** and extract it over your existing extension folder.
2. Go to **`chrome://extensions`** and click the **Reload** icon on **snitchx**.
3. Refresh open Axiom / Terminal tabs.

---

## Links

- Website: [snitchx.io](https://snitchx.io)
- X: [@snitchxio](https://x.com/snitchxio)
- Security policy: [SECURITY.md](./SECURITY.md)
- Changelog: [CHANGELOG.md](./CHANGELOG.md)
- License: [MIT](./LICENSE)
