# Security Policy

## Architecture & Read-Only Guarantees

The **snitchx** Chrome extension is distributed as unminified source in [`extension/`](./extension) and in every release archive so any user can inspect every file (`manifest.json`, `background.js`, `content.js`, `inline.js`, `page-bridge.js`, `hud/*`) before loading it into Chrome.

Key security invariants:

1. **Zero wallet or signing access** — The extension never connects to Solana browser wallets, never prompts for signatures, and never submits transactions or terminal orders.
2. **Strict origin isolation** — The HUD UI runs inside an extension-origin `iframe` wrapped in a closed Shadow DOM (`use_dynamic_url: true` in MV3). All HUD <-> content-script traffic flows through a tab-scoped `chrome.runtime.connect` port brokered by `background.js` (never wildcard `postMessage`).
3. **Passive page bridge** — On `axiom.trade` and `trade.padre.gg`, `page-bridge.js` runs strictly read-only to extract public Solana base58 addresses from virtualized React rows and plot optional chart markers. It never reads cookies, `localStorage`, session tokens, or auth headers.
4. **Activation-gated auto-unlock** — Page scripts cannot spend a user's daily scan quota by navigating between coins; automatic unlocks require a real browser user activation verified in the isolated content-script world.
5. **Single API host** — `host_permissions` is scoped strictly to `https://snitchx.io/*`.

## Verifying Releases

Always download releases only from official links on [snitchx.io](https://snitchx.io) or this repository's Releases page, and check the `.zip` against its `.sha256` file before loading unpacked.

## Reporting a Vulnerability

If you find a security issue in the extension or its permissions model:

- **Do not** open a public GitHub issue with exploit details.
- Reach out privately via **[@snitchxio on X](https://x.com/snitchxio)** or through the security contact listed on **[snitchx.io](https://snitchx.io)** with reproduction steps and affected file paths.

We review reports promptly and publish patched releases with clear changelogs.
