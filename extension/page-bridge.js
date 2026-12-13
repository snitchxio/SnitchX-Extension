/*
 * Read-only MAIN-world bridge for Axiom Unified (axiom.trade) and Terminal
 * (trade.padre.gg). Extracts public Solana base58 addresses from React Fiber
 * props on virtualized rows/modals where plain DOM only shows truncated text,
 * and plots/clears SnitchX execution markers on the TradingView chart.
 *
 * Strictly passive: never reads cookies, storage, auth headers or tokens,
 * and never triggers clicks, orders or network requests.
 */
(() => {
  if (window.__snitchxPageBridge) return;
  window.__snitchxPageBridge = true;

  const SX_DEV_SIM = false; /*__SX_DEV_SIM__*/
  const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const MAX_PULSE_FIBERS = 160;
  const MAX_FIBER_RETRIES = 3;
  const MAX_CHART_SHAPES = 24;
  const MAX_LIVE_HOLDERS = 300;
  const MAX_BACKING_TRADES = 160;
  const MAX_SEEN_TRADES = 400;
  const LIVE_MARKET_EMIT_MS = 400;
  const validAddr = (v) => (typeof v === "string" && B58.test(v) ? v : null);
  let cachedFiberKey = null;
  const rowFiberMemo = new WeakMap();
  const tableColMemo = new WeakMap();
  let lastLiveEmitAt = 0;
  let lastLiveMint = null;
  let lastLiveSig = "";
  let tapeMint = null;
  const seenTradeKeys = new Set();
  const tapeByWallet = new Map();
  let latestTapeMcUsd = null;
  let latestTapeMcSol = null;

  function ensureTapeMint(mint) {
    if (!mint || mint === tapeMint) return;
    tapeMint = mint;
    seenTradeKeys.clear();
    tapeByWallet.clear();
    latestTapeMcUsd = null;
    latestTapeMcSol = null;
  }

  function recordTradeTick(mint, txKey, wallet, side, solAmt, usdAmt, tsRaw) {
    if (!mint || !wallet || !txKey || (side !== "buy" && side !== "sell")) return;
    ensureTapeMint(mint);
    if (seenTradeKeys.has(txKey)) return;
    if (seenTradeKeys.size >= MAX_SEEN_TRADES) {
      const oldest = seenTradeKeys.values().next().value;
      if (oldest !== undefined) seenTradeKeys.delete(oldest);
    }
    seenTradeKeys.add(txKey);
    let agg = tapeByWallet.get(wallet);
    if (!agg) {
      if (tapeByWallet.size >= MAX_LIVE_HOLDERS) {
        const oldest = tapeByWallet.keys().next().value;
        if (oldest !== undefined) tapeByWallet.delete(oldest);
      }
      agg = { tapeSoldSol: 0, tapeSoldUsd: 0, tapeBoughtSol: 0, tapeBoughtUsd: 0, tapeBuyCount: 0, tapeSellCount: 0, lastSide: null, lastSellAtMs: 0 };
      tapeByWallet.set(wallet, agg);
    }
    agg.lastSide = side;
    if (side === "sell") {
      agg.tapeSellCount += 1;
      const parsedTs = toNum(tsRaw);
      const sellMs = parsedTs !== null && parsedTs > 1e12
        ? parsedTs
        : (parsedTs !== null && parsedTs > 1e9 ? parsedTs * 1000 : Date.now());
      if (sellMs > agg.lastSellAtMs) agg.lastSellAtMs = sellMs;
      if (typeof solAmt === "number" && Number.isFinite(solAmt) && solAmt > 0) {
        agg.tapeSoldSol = Math.round((agg.tapeSoldSol + solAmt) * 10_000) / 10_000;
      }
      if (typeof usdAmt === "number" && Number.isFinite(usdAmt) && usdAmt > 0) {
        agg.tapeSoldUsd = Math.round((agg.tapeSoldUsd + usdAmt) * 100) / 100;
      }
    } else {
      agg.tapeBuyCount += 1;
      if (typeof solAmt === "number" && Number.isFinite(solAmt) && solAmt > 0) {
        agg.tapeBoughtSol = Math.round((agg.tapeBoughtSol + solAmt) * 10_000) / 10_000;
      }
      if (typeof usdAmt === "number" && Number.isFinite(usdAmt) && usdAmt > 0) {
        agg.tapeBoughtUsd = Math.round((agg.tapeBoughtUsd + usdAmt) * 100) / 100;
      }
    }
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

  function detectAxiomTradeSide(row) {
    const inner = findAxiomTradeInnerRow(row);
    const scopes = inner && inner !== row ? [inner, row] : [row];
    for (const sc of scopes) {
      if (!sc?.children) continue;
      for (let i = 0; i < sc.children.length; i++) {
        const ch = sc.children[i];
        if (ch.style?.order === "2") {
          const txt = (ch.textContent || "").trim().toLowerCase();
          if (txt === "sell" || txt.startsWith("sell ") || txt.startsWith("s ")) return "sell";
          if (txt === "buy" || txt.startsWith("buy ") || txt.startsWith("b ")) return "buy";
        }
      }
    }
    const typeNode = row.querySelector("[data-side], [data-trade-side], [data-type]");
    if (typeNode) {
      const v = String(
        typeNode.getAttribute("data-side") || typeNode.getAttribute("data-trade-side") || typeNode.getAttribute("data-type") || "",
      ).toLowerCase();
      if (v === "sell" || v === "buy") return v;
    }
    for (const sc of scopes) {
      if (!sc?.children) continue;
      for (let i = 0; i < sc.children.length; i++) {
        const ch = sc.children[i];
        if (ch.style?.order === "1") {
          const cls = String(ch.className || "");
          if (cls.includes("text-decrease") || ch.querySelector?.(".text-decrease")) return "sell";
          if (cls.includes("text-increase") || ch.querySelector?.(".text-increase")) return "buy";
        }
      }
    }
    const bgCls = String(row.children?.[0]?.className || "");
    if (bgCls.includes("from-[#D13") || bgCls.includes("from-[#d13") || bgCls.includes("from-decrease")) return "sell";
    if (bgCls.includes("from-[#2FC") || bgCls.includes("from-[#2fc") || bgCls.includes("from-increase")) return "buy";
    if (inner?.querySelector?.(".text-decrease")) return "sell";
    if (inner?.querySelector?.(".text-increase")) return "buy";
    for (const sc of scopes) {
      if (!sc?.children) continue;
      for (let i = 0; i < sc.children.length; i++) {
        const ch = sc.children[i];
        if (ch.style?.order === "3" || ch.style?.order === "6") continue;
        const t = (ch.textContent || "").trim();
        if (t === "Sell" || t === "S") return "sell";
        if (t === "Buy" || t === "B") return "buy";
      }
    }
    return null;
  }

  function toNum(v) {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string" && v.trim()) {
      const n = Number(v.replace(/[$,%+\s]/g, ""));
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function parseCompactUsd(raw) {
    const m = String(raw || "").match(/\$([0-9]+(?:\.[0-9]+)?)\s*([KMB])?(?![A-Za-z])/i);
    if (!m) return null;
    let n = Number(m[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    const u = (m[2] || "").toUpperCase();
    if (u === "K") n *= 1e3;
    else if (u === "M") n *= 1e6;
    else if (u === "B") n *= 1e9;
    return Math.round(n * 100) / 100;
  }

  const WSOL_MINT_ADDR = "So11111111111111111111111111111111111111112";

  function extractSpacedText(el) {
    if (!el) return "";
    if (!el.children || el.children.length === 0) return String(el.textContent || "").trim();
    const parts = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        const t = String(node.textContent || "").trim();
        if (t) parts.push(t);
        return;
      }
      const list = node.childNodes && node.childNodes.length ? node.childNodes : node.children;
      if (list && list.length) {
        for (let i = 0; i < list.length; i++) walk(list[i]);
      } else {
        const t = String(node.textContent || "").trim();
        if (t) parts.push(t);
      }
    };
    walk(el);
    return parts.join(" ");
  }

  /**
   * Resolves SOL from explicit `*Sol` fields first, accepting ambiguous `*InQuote`/`*Quote` values ONLY when
   * quote is confirmed to be SOL (explicit quote symbol/mint) or cross-checks cleanly against USD ($15–$2,500/SOL).
   * Prevents inverted WSOL/TOKEN pairs (where quote is raw memecoin units) from injecting 226K+ bogus SOL.
   */
  function resolveSolFromQuote(explicitSol, quoteVal, usdVal, metaObj, pairObj) {
    if (explicitSol !== null && explicitSol >= 0) return explicitSol;
    if (quoteVal === null || quoteVal < 0) return null;
    if (quoteVal === 0 && (usdVal === null || usdVal === 0)) return 0;
    const qSym = String(
      metaObj?.quoteSymbol ?? metaObj?.quoteToken?.symbol ?? pairObj?.quoteSymbol ?? pairObj?.quoteToken?.symbol ?? "",
    ).trim().toUpperCase();
    const qMint = String(
      metaObj?.quoteMint ?? metaObj?.quoteTokenAddress ?? metaObj?.quoteToken?.address
      ?? pairObj?.quoteMint ?? pairObj?.quoteTokenAddress ?? pairObj?.quoteToken?.address ?? "",
    ).trim();
    const explicitlyNonSol = (qSym && qSym !== "SOL" && qSym !== "WSOL") || (qMint && qMint !== WSOL_MINT_ADDR);
    if (explicitlyNonSol) return null;
    const explicitlySol = qSym === "SOL" || qSym === "WSOL" || qMint === WSOL_MINT_ADDR;
    if (usdVal !== null && usdVal > 0 && quoteVal > 0) {
      const impliedSolUsd = usdVal / quoteVal;
      if (impliedSolUsd >= 15 && impliedSolUsd <= 2500) return quoteVal;
      return null;
    }
    const maxUncheckedSol = explicitlySol ? 10_000 : 500;
    return quoteVal <= maxUncheckedSol ? quoteVal : null;
  }

  function parseTradeCellAmount(rawText) {
    const stripped = String(rawText || "")
      .replace(/\([^)]*\)/g, " ")
      .replace(/[0-9.,]+\s*[KMBT]?\s*\/\s*\d+(?:\s*tx(?:ns?)?)?/gi, " ")
      .trim();
    if (!stripped || /^[-—–]+$/.test(stripped)) return null;
    const m = stripped.match(/([+-]?\s*\$?\s*[0-9][0-9,]*(?:\.[0-9]+)?)\s*([KMBT])?(?!\s*%)(?:\s*(SOL))?/i);
    if (!m) return null;
    const isUsd = m[1].includes("$");
    const hasSolTag = Boolean(m[3]);
    let n = Number(m[1].replace(/[$,+\s]/g, ""));
    if (!Number.isFinite(n) || n < 0) return null;
    const u = (m[2] || "").toUpperCase();
    // Non-USD values carrying K/M/B/T suffixes without an explicit SOL label are token counts (e.g. 226.7K tokens).
    if (!isUsd && u && !hasSolTag) return null;
    if (u === "K") n *= 1e3;
    else if (u === "M") n *= 1e6;
    else if (u === "B") n *= 1e9;
    else if (u === "T") n *= 1e12;
    if (!isUsd && !hasSolTag && n > 10_000) return null;
    return isUsd ? { usd: Math.round(n * 100) / 100 } : { sol: Math.round(n * 10_000) / 10_000 };
  }

  function scanHeaderRowCols(el) {
    if (!el || !el.children || el.children.length < 3 || el.children.length > 16) return null;
    let boughtIdx = -1;
    let soldIdx = -1;
    let remIdx = -1;
    for (let i = 0; i < el.children.length; i++) {
      const txt = (el.children[i].textContent || "").trim();
      if (!txt || txt.length > 40) continue;
      if (boughtIdx < 0 && /^bought\b/i.test(txt)) boughtIdx = i;
      else if (soldIdx < 0 && /^sold\b/i.test(txt)) soldIdx = i;
      else if (remIdx < 0 && /^(?:remaining|supply|%\s*supply|holding)\b/i.test(txt)) remIdx = i;
    }
    if (boughtIdx < 0 && soldIdx < 0) return null;
    return { headerEl: el, boughtIdx, soldIdx, remIdx };
  }

  function findTableColumnMap(row) {
    let cur = row.parentElement;
    for (let up = 0; cur && up < 6; up++, cur = cur.parentElement) {
      const cached = tableColMemo.get(cur);
      if (cached && cached.headerEl && cur.contains(cached.headerEl)) {
        const rechecked = scanHeaderRowCols(cached.headerEl);
        if (rechecked) return rechecked;
      }
      for (let i = 0; i < cur.children.length; i++) {
        const ch = cur.children[i];
        if (ch === row || ch.contains(row)) continue;
        const direct = scanHeaderRowCols(ch);
        if (direct) {
          tableColMemo.set(cur, direct);
          return direct;
        }
        if (ch.children && ch.children.length > 0 && ch.children.length <= 3) {
          for (let j = 0; j < ch.children.length; j++) {
            const sub = scanHeaderRowCols(ch.children[j]);
            if (sub) {
              tableColMemo.set(cur, sub);
              return sub;
            }
          }
        }
      }
    }
    return null;
  }

  function extractDomRowMetrics(row) {
    const colMap = findTableColumnMap(row);
    if (!colMap) return null;
    const cells = row.children.length >= 3
      ? row.children
      : (row.firstElementChild?.children?.length >= 3 ? row.firstElementChild.children : row.children);
    if (!cells || cells.length < 3) return null;
    const out = {};
    if (colMap.boughtIdx >= 0 && colMap.boughtIdx < cells.length) {
      const amt = parseTradeCellAmount(extractSpacedText(cells[colMap.boughtIdx]));
      if (amt?.sol != null) out.boughtSol = amt.sol;
      if (amt?.usd != null) out.boughtUsd = amt.usd;
    }
    if (colMap.soldIdx >= 0 && colMap.soldIdx < cells.length) {
      const amt = parseTradeCellAmount(extractSpacedText(cells[colMap.soldIdx]));
      if (amt?.sol != null) out.soldSol = amt.sol;
      if (amt?.usd != null) out.soldUsd = amt.usd;
    }
    if (colMap.remIdx >= 0 && colMap.remIdx < cells.length) {
      const m = String(cells[colMap.remIdx].textContent || "").match(/([0-9]+(?:\.[0-9]+)?)\s*%/);
      if (m) {
        const pct = Number(m[1]);
        if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
          out.remainingBps = Math.min(10_000, Math.round(pct * 100));
        }
      }
    }
    return Object.keys(out).length ? out : null;
  }

  function mergeHolderMetrics(primary, fallback) {
    if (!primary && !fallback) return null;
    if (!primary) return fallback;
    if (!fallback) return primary;
    return { ...fallback, ...primary };
  }

  function parseHolderMetrics(obj, pairObj) {
    if (!obj || typeof obj !== "object") return null;
    let remainingBps = null;
    const rawPct = toNum(
      obj.remainingPercentage ?? obj.percentage ?? obj.supplyPercentage ?? obj.pct ?? obj.percent ?? obj.holdingPercentage ?? obj.remainingSupplyPct,
    );
    if (rawPct !== null && rawPct >= 0 && rawPct <= 100) {
      remainingBps = Math.min(10_000, Math.round(rawPct * 100));
    } else {
      const tok = toNum(obj.tokenBalance ?? obj.tokensRemaining ?? obj.remainingTokens ?? obj.holdingTokens);
      const supply = toNum(pairObj?.supply ?? pairObj?.totalSupply ?? obj.totalSupply) || 1_000_000_000;
      if (tok !== null && tok >= 0 && supply > 0) {
        const normalizedTok = tok > 1e12 ? tok / 1e6 : tok;
        remainingBps = Math.min(10_000, Math.round((normalizedTok / supply) * 10_000));
      }
    }
    const boughtUsd = toNum(
      obj.totalBoughtUsd ?? obj.boughtUsd ?? obj.usdBought ?? obj.boughtAmountUsd ?? obj.totalBuyUsd
      ?? obj.boughtInUsd ?? obj.buyVolumeUsd ?? obj.bought?.usd,
    );
    const soldUsd = toNum(
      obj.totalSoldUsd ?? obj.soldUsd ?? obj.usdSold ?? obj.soldAmountUsd ?? obj.totalSellUsd
      ?? obj.soldInUsd ?? obj.sellVolumeUsd ?? obj.sold?.usd,
    );
    const holdingUsd = toNum(
      obj.remainingUsd ?? obj.holdingUsd ?? obj.valueUsd ?? obj.balanceUsd ?? obj.unrealizedUsd ?? obj.remaining?.usd,
    );
    const explicitBoughtSol = toNum(
      obj.totalBoughtSol ?? obj.boughtSol ?? obj.solBought ?? obj.buySol ?? obj.boughtAmountSol ?? obj.totalBuySol
      ?? obj.solAmountBought ?? obj.buyAmountInSol ?? obj.bought?.sol ?? obj.bought?.amountSol,
    );
    const quoteBought = toNum(
      obj.boughtInQuote ?? obj.totalBoughtInQuote ?? obj.buyVolumeInQuote ?? obj.quoteBought ?? obj.boughtQuote
      ?? obj.bought?.quote ?? obj.bought?.amountInQuote,
    );
    const boughtSol = resolveSolFromQuote(explicitBoughtSol, quoteBought, boughtUsd, obj, pairObj);
    const explicitSoldSol = toNum(
      obj.totalSoldSol ?? obj.soldSol ?? obj.solSold ?? obj.sellSol ?? obj.soldAmountSol ?? obj.totalSellSol
      ?? obj.solAmountSold ?? obj.sellAmountInSol ?? obj.sold?.sol ?? obj.sold?.amountSol,
    );
    const quoteSold = toNum(
      obj.soldInQuote ?? obj.totalSoldInQuote ?? obj.sellVolumeInQuote ?? obj.quoteSold ?? obj.soldQuote
      ?? obj.sold?.quote ?? obj.sold?.amountInQuote,
    );
    const soldSol = resolveSolFromQuote(explicitSoldSol, quoteSold, soldUsd, obj, pairObj);
    const explicitHoldingSol = toNum(
      obj.remainingSol ?? obj.holdingSol ?? obj.valueSol ?? obj.balanceSol ?? obj.unrealizedSol ?? obj.remaining?.sol,
    );
    const quoteHolding = toNum(
      obj.remainingInQuote ?? obj.holdingInQuote ?? obj.remainingQuote ?? obj.unrealizedInQuote ?? obj.remaining?.quote,
    );
    const holdingSol = resolveSolFromQuote(explicitHoldingSol, quoteHolding, holdingUsd, obj, pairObj);
    const pairMcSol = toNum(pairObj?.marketCapSol ?? pairObj?.mcSol);
    const pairMcUsd = toNum(pairObj?.marketCapUsd ?? pairObj?.marketCap ?? pairObj?.mcUsd);
    if (
      remainingBps === null && boughtSol === null && soldSol === null && holdingSol === null
      && boughtUsd === null && soldUsd === null && pairMcSol === null && pairMcUsd === null
    ) {
      return null;
    }
    return {
      ...(remainingBps !== null ? { remainingBps } : {}),
      ...(boughtSol !== null && boughtSol >= 0 ? { boughtSol: Math.round(boughtSol * 10_000) / 10_000 } : {}),
      ...(soldSol !== null && soldSol >= 0 ? { soldSol: Math.round(soldSol * 10_000) / 10_000 } : {}),
      ...(holdingSol !== null && holdingSol >= 0 ? { holdingSol: Math.round(holdingSol * 10_000) / 10_000 } : {}),
      ...(boughtUsd !== null && boughtUsd >= 0 ? { boughtUsd: Math.round(boughtUsd * 100) / 100 } : {}),
      ...(soldUsd !== null && soldUsd >= 0 ? { soldUsd: Math.round(soldUsd * 100) / 100 } : {}),
      ...(pairMcSol !== null && pairMcSol > 0 ? { pairMcSol: Math.round(pairMcSol * 100) / 100 } : {}),
      ...(pairMcUsd !== null && pairMcUsd > 0 ? { pairMcUsd: Math.round(pairMcUsd * 100) / 100 } : {}),
    };
  }

  function readMintFromFiber(el) {
    let cur = getFiber(el);
    for (let depth = 0; cur && depth < 10; depth++, cur = cur.return) {
      const p = cur.memoizedProps;
      if (!p || typeof p !== "object") continue;
      const m = validAddr(p.tokenAddress)
        || validAddr(p.baseTokenAddress)
        || validAddr(p.mint)
        || validAddr(p.mintAddress)
        || validAddr(p.pair?.tokenAddress)
        || validAddr(p.pair?.baseTokenAddress)
        || validAddr(p.pair?.mint)
        || validAddr(p.token?.address)
        || validAddr(p.token?.tokenAddress)
        || validAddr(p.token?.mint)
        || validAddr(p.tokenInfo?.address)
        || validAddr(p.tokenInfo?.tokenAddress);
      if (m) return m;
    }
    return null;
  }

  function extractLiveMint(site) {
    if (site === "axiom") {
      const m = location.pathname.match(/^\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:\/|$)/)?.[1];
      if (m) return m;
    }
    const solTok = document.querySelector('a[href*="solscan.io/token/"]')?.getAttribute("href") || "";
    const tokM = solTok.match(/\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1];
    if (tokM) return tokM;
    const pumpTok = document.querySelector('a[href*="pump.fun/coin/"]')?.getAttribute("href") || "";
    const pumpM = pumpTok.match(/\/coin\/([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1];
    if (pumpM) return pumpM;
    const padreImg = document.querySelector('div[data-testid="token-info"] img[src*="thumbnails.padre.gg/SOLANA-"]')?.getAttribute("src") || "";
    const pM = padreImg.match(/SOLANA-([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1];
    if (pM) return pM;
    const tokenInfo = document.querySelector('div[data-testid="token-info"]');
    if (tokenInfo) {
      const fm = readMintFromFiber(tokenInfo);
      if (fm) return fm;
    }
    const isCoinRoute = /^\/(?:meme|token|trade)\//.test(location.pathname || "")
      || Boolean(document.querySelector('iframe[title="Financial Chart"]'));
    if (isCoinRoute) {
      const probes = [];
      const hdr = document.querySelector("header");
      if (hdr) probes.push(hdr, hdr.firstElementChild);
      const main = document.querySelector("main");
      if (main) {
        probes.push(main);
        for (let i = 0; i < Math.min(3, main.children.length); i++) probes.push(main.children[i]);
      }
      for (const el of probes) {
        if (!el) continue;
        const fm = readMintFromFiber(el);
        if (fm) return fm;
      }
    }
    return null;
  }

  function extractHeaderMarketCap(site) {
    let usd = null;
    let sol = null;
    const readMcFromObj = (obj) => {
      if (!obj || typeof obj !== "object") return;
      if (sol === null) {
        const s = toNum(obj.marketCapSol ?? obj.mcSol);
        if (s !== null && s > 0 && s < 1e9) sol = Math.round(s * 100) / 100;
      }
      if (usd === null) {
        const explicitUsd = toNum(obj.marketCapUsd ?? obj.mcUsd ?? obj.fdvUsd);
        const fallbackMc = explicitUsd === null ? toNum(obj.marketCap) : null;
        const u = explicitUsd !== null
          ? explicitUsd
          : (fallbackMc !== null && (sol === null || Math.abs(fallbackMc - sol) > 0.01) ? fallbackMc : null);
        if (u !== null && u >= 100 && u < 1e12) usd = Math.round(u * 100) / 100;
      }
    };
    const tokenInfo = document.querySelector('div[data-testid="token-info"]');
    const hdr = document.querySelector("header");
    const main = document.querySelector("main");
    const fiberProbes = [tokenInfo, hdr, hdr?.firstElementChild, main].filter(Boolean);
    if (main) {
      for (let i = 0; i < Math.min(3, main.children.length); i++) fiberProbes.push(main.children[i]);
    }
    for (const el of fiberProbes) {
      let cur = getFiber(el);
      for (let depth = 0; cur && depth < 10 && (usd === null || sol === null); depth++, cur = cur.return) {
        const p = cur.memoizedProps;
        if (!p || typeof p !== "object") continue;
        readMcFromObj(p);
        readMcFromObj(p.pair);
        readMcFromObj(p.token);
        readMcFromObj(p.tokenInfo);
        readMcFromObj(p.pairInfo);
        readMcFromObj(p.data);
      }
      if (usd !== null && sol !== null) break;
    }
    if (usd === null) {
      const containers = [tokenInfo, hdr, main?.firstElementChild, site === "axiom" ? main : null].filter(Boolean);
      const seen = new Set();
      let scanned = 0;
      for (const root of containers) {
        if (usd !== null || scanned >= 260) break;
        const nodes = root.querySelectorAll("span, div, p");
        for (let i = 0; i < nodes.length && scanned < 260; i++) {
          const el = nodes[i];
          if (seen.has(el)) continue;
          seen.add(el);
          scanned += 1;
          if (el.children.length > 0) continue;
          const lbl = (el.textContent || "").trim();
          if (!lbl || lbl.length > 16 || !/^(?:market\s*cap|mkt\s*cap|mc)$/i.test(lbl)) continue;
          const parent = el.parentElement;
          if (!parent) continue;
          const candidates = [...parent.children];
          if (parent.parentElement && parent.parentElement.children.length <= 4) {
            candidates.push(...parent.parentElement.children);
          }
          for (const sib of candidates) {
            if (sib === el) continue;
            const parsed = parseCompactUsd(sib.textContent);
            if (parsed !== null && parsed >= 100) {
              usd = parsed;
              break;
            }
          }
          if (usd !== null) break;
        }
      }
    }
    return { usd, sol };
  }

  function extractBackingListHolders(probeEl, liveHolders, seenFibers) {
    let pairMcSol = null;
    let pairMcUsd = null;
    if (!probeEl) return { pairMcSol, pairMcUsd };
    let cur = getFiber(probeEl);
    for (let depth = 0; cur && depth < 14; depth++, cur = cur.return) {
      if (seenFibers) {
        if (seenFibers.has(cur)) break;
        seenFibers.add(cur);
      }
      const p = cur.memoizedProps;
      if (!p || typeof p !== "object") continue;
      const pairObj = p.pair ?? p.token ?? p.pairInfo ?? p.tokenInfo ?? null;
      if (pairObj && typeof pairObj === "object") {
        const ms = toNum(pairObj.marketCapSol ?? pairObj.mcSol);
        const mu = toNum(pairObj.marketCapUsd ?? pairObj.marketCap ?? pairObj.mcUsd);
        if (ms && ms > 0 && !pairMcSol) pairMcSol = Math.round(ms * 100) / 100;
        if (mu && mu > 0 && !pairMcUsd) pairMcUsd = Math.round(mu * 100) / 100;
      }
      const arrays = [
        p.holders,
        p.traders,
        p.topTraders,
        p.earlyBuyers,
        p.buyers,
        p.rowData,
        p.data?.rowData,
        p.data?.holders,
        p.data?.traders,
        p.data?.items,
        p.items,
      ];
      for (const arr of arrays) {
        if (!Array.isArray(arr) || arr.length === 0) continue;
        const limit = Math.min(arr.length, MAX_LIVE_HOLDERS);
        for (let i = 0; i < limit; i++) {
          const entry = arr[i];
          if (!entry || typeof entry !== "object") continue;
          if (entry.isLp || entry.specialAccountType === "lp") continue;
          if (entry.txnHash || entry.signature) continue;
          const explicitWallet = validAddr(entry.walletAddress)
            || validAddr(entry.makerAddress)
            || validAddr(entry.maker);
          if (!explicitWallet && (entry.tokenAddress || entry.pairAddress)) continue;
          const wallet = explicitWallet || validAddr(entry.address);
          if (!wallet) continue;
          const metrics = parseHolderMetrics(entry, pairObj);
          if (!metrics) continue;
          if (metrics.pairMcSol && !pairMcSol) pairMcSol = metrics.pairMcSol;
          if (metrics.pairMcUsd && !pairMcUsd) pairMcUsd = metrics.pairMcUsd;
          if (
            metrics.remainingBps === undefined
            && metrics.boughtSol === undefined
            && metrics.soldSol === undefined
            && metrics.holdingSol === undefined
            && metrics.boughtUsd === undefined
            && metrics.soldUsd === undefined
          ) {
            continue;
          }
          const existing = liveHolders.get(wallet);
          liveHolders.set(wallet, existing ? mergeHolderMetrics(existing, metrics) : metrics);
        }
      }
    }
    return { pairMcSol, pairMcUsd };
  }

  function emitLiveMarket(site, holdersMap, pairMcSol, pairMcUsd) {
    const rootEl = document.documentElement;
    if (!rootEl) return;
    const mint = extractLiveMint(site);
    if (!mint) return;
    const now = Date.now();
    if (mint === lastLiveMint && now - lastLiveEmitAt < LIVE_MARKET_EMIT_MS) return;
    const titleMcUsd = parseCompactUsd(document.title);
    const tapeMcUsd = tapeMint === mint ? latestTapeMcUsd : null;
    const tapeMcSol = tapeMint === mint ? latestTapeMcSol : null;
    const headerMc = (!pairMcUsd && !tapeMcUsd) || (!pairMcSol && !tapeMcSol)
      ? extractHeaderMarketCap(site)
      : { usd: null, sol: null };
    const marketCapUsd = pairMcUsd || tapeMcUsd || headerMc.usd || titleMcUsd || null;
    const marketCapSol = pairMcSol || tapeMcSol || headerMc.sol || null;
    const holders = {};
    let count = 0;
    const mergeClean = (pk, m) => {
      if (!holders[pk]) {
        if (count >= MAX_LIVE_HOLDERS) return;
        holders[pk] = {};
        count += 1;
      }
      const clean = holders[pk];
      if (typeof m.remainingBps === "number") clean.remainingBps = m.remainingBps;
      if (typeof m.boughtSol === "number") clean.boughtSol = m.boughtSol;
      if (typeof m.soldSol === "number") clean.soldSol = m.soldSol;
      if (typeof m.holdingSol === "number") clean.holdingSol = m.holdingSol;
      if (typeof m.boughtUsd === "number") clean.boughtUsd = m.boughtUsd;
      if (typeof m.soldUsd === "number") clean.soldUsd = m.soldUsd;
      if (typeof m.tapeSoldSol === "number" && m.tapeSoldSol > 0) clean.tapeSoldSol = m.tapeSoldSol;
      if (typeof m.tapeSoldUsd === "number" && m.tapeSoldUsd > 0) clean.tapeSoldUsd = m.tapeSoldUsd;
      if (typeof m.tapeBoughtSol === "number" && m.tapeBoughtSol > 0) clean.tapeBoughtSol = m.tapeBoughtSol;
      if (typeof m.tapeBoughtUsd === "number" && m.tapeBoughtUsd > 0) clean.tapeBoughtUsd = m.tapeBoughtUsd;
      if (typeof m.tapeBuyCount === "number" && m.tapeBuyCount > 0) clean.tapeBuyCount = m.tapeBuyCount;
      if (typeof m.tapeSellCount === "number" && m.tapeSellCount > 0) clean.tapeSellCount = m.tapeSellCount;
      if (typeof m.lastSellAtMs === "number" && m.lastSellAtMs > 0) clean.tapeLastSellAtMs = m.lastSellAtMs;
    };
    for (const [pk, m] of holdersMap.entries()) {
      mergeClean(pk, m);
    }
    if (tapeMint === mint) {
      for (const [pk, t] of tapeByWallet.entries()) {
        if (t.tapeSoldSol > 0 || t.tapeSoldUsd > 0 || t.tapeBoughtSol > 0 || t.tapeBoughtUsd > 0 || (t.tapeBuyCount >= 2 && t.tapeSellCount >= 2)) {
          mergeClean(pk, t);
        }
      }
    }
    for (const pk of Object.keys(holders)) {
      if (Object.keys(holders[pk]).length === 0) {
        delete holders[pk];
        count -= 1;
      }
    }
    if (!marketCapUsd && !marketCapSol && count === 0) return;
    const payload = { mint, marketCapUsd, marketCapSol, holders, atMs: now };
    const sig = JSON.stringify({ mint, marketCapUsd, marketCapSol, holders });
    if (sig === lastLiveSig) return;
    lastLiveMint = mint;
    lastLiveSig = sig;
    lastLiveEmitAt = now;
    rootEl.dataset.sxLiveMarket = JSON.stringify(payload);
    rootEl.dispatchEvent(new Event("sx:live-market"));
  }

  function currentSite() {
    const sim = SX_DEV_SIM ? (document.documentElement?.dataset?.sxSimHost || "") : "";
    const host = (sim || location.hostname || "").toLowerCase();
    if (host === "axiom.trade" || host.endsWith(".axiom.trade")) return "axiom";
    if (host === "trade.padre.gg" || host.endsWith(".padre.gg")) return "terminal";
    return null;
  }

  function getFiber(el) {
    if (!el || typeof el !== "object") return null;
    if (SX_DEV_SIM && el.__sxMockFiber) return el.__sxMockFiber;
    if (cachedFiberKey && cachedFiberKey in el) return el[cachedFiberKey];
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")) {
        cachedFiberKey = k;
        return el[k];
      }
    }
    return null;
  }

  function readMemoizedRowFiber(row, probeEl, reader) {
    const fiber = getFiber(probeEl || row);
    const props = fiber?.memoizedProps ?? null;
    const parentProps = fiber?.return?.memoizedProps ?? null;
    const posKey = `${row.style?.top ?? ""}|${row.style?.transform ?? ""}`;
    const prev = rowFiberMemo.get(row);
    if (
      prev &&
      prev.fiber === fiber &&
      prev.props === props &&
      prev.parentProps === parentProps &&
      prev.posKey === posKey &&
      (!prev.sourceFiber || prev.sourceFiber.memoizedProps === prev.sourceProps)
    ) {
      return prev.result;
    }
    const result = reader(row);
    rowFiberMemo.set(row, {
      fiber,
      props,
      parentProps,
      posKey,
      sourceFiber: result.sourceFiber ?? null,
      sourceProps: result.sourceProps ?? null,
      result,
    });
    return result;
  }

  function setOrDel(el, attr, val) {
    if (!el) return;
    if (val) {
      if (el.getAttribute(attr) !== val) el.setAttribute(attr, val);
    } else if (el.hasAttribute(attr)) {
      el.removeAttribute(attr);
    }
  }

  /* ---------- Axiom Fiber readers ---------- */

  function extractAxiomPulseMeta(card) {
    const start = getFiber(card);
    if (!start) return { dev: null, pair: null };
    let dev = null;
    let pair = null;
    const check = (p) => {
      if (!p || typeof p !== "object") return;
      if (!dev) {
        dev = validAddr(p.devAddress)
          || validAddr(p.protocolDetails?.creator)
          || validAddr(p.token?.devAddress)
          || validAddr(p.pair?.creator)
          || validAddr(p.pair?.extra?.devAddress);
      }
      if (!pair) pair = validAddr(p.pairAddress) || validAddr(p.pair?.pairAddress);
    };
    let cur = start;
    for (let up = 0; cur && up < 5 && (!dev || !pair); up++, cur = cur.return) check(cur.memoizedProps);
    const queue = [start];
    let visited = 0;
    while (queue.length && visited < MAX_PULSE_FIBERS && (!dev || !pair)) {
      const node = queue.shift();
      visited += 1;
      check(node.memoizedProps);
      if (node.child) queue.push(node.child);
      if (node.sibling && node !== start) queue.push(node.sibling);
    }
    return { dev, pair };
  }

  function extractAxiomRowWallet(row) {
    const probes = [row.firstElementChild, row, row.querySelector("button")].filter(Boolean);
    for (const el of probes) {
      let cur = getFiber(el);
      for (let depth = 0; cur && depth < 10; depth++, cur = cur.return) {
        const p = cur.memoizedProps;
        if (!p || typeof p !== "object") continue;
        if (p.holder && typeof p.holder === "object") {
          const isLp = p.holder.specialAccountType === "lp" || Boolean(p.holder.isLp);
          const wallet = validAddr(p.holder.walletAddress) || validAddr(p.holder.address);
          const metrics = isLp ? null : parseHolderMetrics(p.holder, p.pair ?? p.token ?? null);
          if (isLp || wallet) return { wallet: isLp ? null : wallet, isLp, metrics, sourceFiber: cur, sourceProps: p };
        }
        if (p.trader && typeof p.trader === "object") {
          const wallet = validAddr(p.trader.makerAddress) || validAddr(p.trader.walletAddress) || validAddr(p.trader.address);
          const metrics = parseHolderMetrics(p.trader, p.pair ?? p.token ?? null);
          if (wallet) return { wallet, isLp: false, metrics, sourceFiber: cur, sourceProps: p };
        }
        const direct = validAddr(p.makerAddress) || validAddr(p.walletAddress);
        if (direct) return { wallet: direct, isLp: false, metrics: null, sourceFiber: cur, sourceProps: p };
      }
    }
    return { wallet: null, isLp: false };
  }

  function extractAxiomModalWallet(modal) {
    const probes = [
      modal.querySelector('input[title="Rename to track"]'),
      modal.querySelector('button[class*="group/address"]'),
      modal.firstElementChild,
      modal,
    ].filter(Boolean);
    for (const btn of modal.querySelectorAll("button")) {
      if (btn.textContent && btn.textContent.includes("Active Positions")) {
        probes.unshift(btn);
        break;
      }
    }
    for (const el of probes) {
      let cur = getFiber(el);
      for (let depth = 0; cur && depth < 18; depth++, cur = cur.return) {
        const p = cur.memoizedProps;
        if (!p || typeof p !== "object") continue;
        const w = validAddr(p.walletAddress)
          || validAddr(p.searchAddress)
          || validAddr(p.traderAddress)
          || validAddr(p.trader?.makerAddress);
        if (w) return w;
      }
    }
    return null;
  }

  function scanAxiom() {
    for (const card of document.querySelectorAll('div[role="row"][data-pulse-chain="sol"]:not([aria-busy="true"]) div[data-pulse-token-address]')) {
      const mint = card.getAttribute("data-pulse-token-address") || "";
      const prevMint = card.dataset.sxPulseScanned || "";
      const tries = prevMint === mint ? Number(card.dataset.sxPulseTries || "0") : 0;
      if (prevMint === mint && (card.hasAttribute("data-sx-dev") || tries >= MAX_FIBER_RETRIES)) continue;
      const { dev, pair } = extractAxiomPulseMeta(card);
      setOrDel(card, "data-sx-dev", dev);
      setOrDel(card, "data-sx-pair", pair);
      card.dataset.sxPulseScanned = mint;
      card.dataset.sxPulseTries = String(tries + 1);
    }

    const liveHolders = new Map();
    const seenBackingFibers = new Set();
    let pairMcSol = null;
    let pairMcUsd = null;
    for (const scroller of document.querySelectorAll("div.scroll-gutter-stable")) {
      const scrollerBacking = extractBackingListHolders(scroller, liveHolders, seenBackingFibers);
      if (scrollerBacking.pairMcSol && !pairMcSol) pairMcSol = scrollerBacking.pairMcSol;
      if (scrollerBacking.pairMcUsd && !pairMcUsd) pairMcUsd = scrollerBacking.pairMcUsd;
      let probedRowBacking = false;
      for (const row of scroller.querySelectorAll('div[style*="height: 48px"], div[style*="height:48px"]')) {
        if (row.style.position !== "absolute") continue;
        if (row.querySelector('a[href*="/token/"]')) {
          setOrDel(row, "data-sx-wallet", null);
          setOrDel(row, "data-sx-lp", null);
          continue;
        }
        if (!probedRowBacking) {
          probedRowBacking = true;
          const rowBacking = extractBackingListHolders(row.firstElementChild || row, liveHolders, seenBackingFibers);
          if (rowBacking.pairMcSol && !pairMcSol) pairMcSol = rowBacking.pairMcSol;
          if (rowBacking.pairMcUsd && !pairMcUsd) pairMcUsd = rowBacking.pairMcUsd;
        }
        const { wallet, isLp, metrics: fiberMetrics } = readMemoizedRowFiber(row, row.firstElementChild || row, extractAxiomRowWallet);
        setOrDel(row, "data-sx-wallet", isLp ? null : wallet);
        setOrDel(row, "data-sx-lp", isLp ? "1" : null);
        const metrics = !isLp && wallet ? mergeHolderMetrics(fiberMetrics, extractDomRowMetrics(row)) : null;
        if (!isLp && wallet && metrics) {
          liveHolders.set(wallet, mergeHolderMetrics(metrics, liveHolders.get(wallet)));
          if (metrics.pairMcSol && !pairMcSol) pairMcSol = metrics.pairMcSol;
          if (metrics.pairMcUsd && !pairMcUsd) pairMcUsd = metrics.pairMcUsd;
        }
      }
    }

    const openMint = extractLiveMint("axiom");
    if (openMint) {
      ensureTapeMint(openMint);
      let tradeRowIdx = 0;
      for (const row of document.querySelectorAll("div[data-layout][data-maker-address]")) {
        const inner = findAxiomTradeInnerRow(row);
        const cells = inner?.children || row.children;
        const isCompact = row.getAttribute("data-layout") === "compact";
        if (tradeRowIdx === 0) {
          let mc = null;
          for (let i = 0; i < cells.length; i++) {
            const c = parseCompactUsd(cells[i].textContent);
            if (c && c > 0) { mc = c; break; }
          }
          if (!mc) mc = parseCompactUsd(row.textContent);
          if (mc && mc > 0) latestTapeMcUsd = mc;
        }
        tradeRowIdx += 1;
        const wallet = validAddr(row.getAttribute("data-maker-address"));
        const txKey = row.getAttribute("data-transaction-key") || row.querySelector?.("button[data-transaction-key]")?.getAttribute("data-transaction-key");
        if (!wallet || !txKey || seenTradeKeys.has(txKey)) continue;
        const side = detectAxiomTradeSide(row);
        if (!side) continue;
        let solAmt = null;
        let usdAmt = null;
        const totalEl = row.querySelector('[aria-label^="Total:"]:not([data-row-accessory="fee"])');
        const totalLbl = totalEl?.getAttribute("aria-label") || "";
        const solM = totalLbl.match(/Total:\s*([0-9.,]+)\s*SOL/i);
        if (solM) {
          solAmt = toNum(solM[1].replace(/,/g, ""));
        } else {
          const targetOrder = isCompact ? "1" : "5";
          for (let i = 0; i < cells.length; i++) {
            const ch = cells[i];
            if (ch.style?.order === targetOrder) {
              const rawTxt = extractSpacedText(ch);
              const parsed = parseTradeCellAmount(rawTxt);
              if (parsed?.sol != null) solAmt = parsed.sol;
              if (parsed?.usd != null) usdAmt = parsed.usd;
              if (solAmt == null && usdAmt == null && isCompact) {
                const hasSolIcon = Boolean(ch.querySelector?.('img[src*="sol-fill"], img[src*="sol."]'));
                const n = toNum(rawTxt.replace(/[^0-9.]/g, ""));
                if (n != null && n > 0) {
                  if (rawTxt.includes("$")) usdAmt = n;
                  else if (hasSolIcon || n < 10_000) solAmt = n;
                }
              }
              break;
            }
          }
        }
        recordTradeTick(openMint, txKey, wallet, side, solAmt, usdAmt);
      }
    }

    for (const modal of document.querySelectorAll("div.global-modal-overlay")) {
      setOrDel(modal, "data-sx-modal-wallet", extractAxiomModalWallet(modal));
    }
    emitLiveMarket("axiom", liveHolders, pairMcSol, pairMcUsd);
  }

  /* ---------- Terminal (Padre) Fiber readers ---------- */

  function extractTerminalTrenchesMeta(item) {
    const rawAttr = item.getAttribute("data-trenches-item") || "";
    const mint = rawAttr.match(/^SOLANA:([1-9A-HJ-NP-Za-km-z]{32,44})-/)?.[1] || null;
    const row = item.closest("[data-index]") || item.closest('[class*="_row_"]') || item.parentElement;
    const img = item.querySelector('img[src*="thumbnails.padre.gg/SOLANA-"]');
    const probes = [row, item, img].filter(Boolean);
    for (const el of probes) {
      let cur = getFiber(el);
      for (let depth = 0; cur && depth < 14; depth++, cur = cur.return) {
        const p = cur.memoizedProps;
        if (!p || typeof p !== "object") continue;
        let entry = null;
        if (Array.isArray(p.data?.rowData)) {
          const idx = Number.isInteger(p.index) ? p.index : Number(row?.getAttribute("data-index"));
          const byIdx = Number.isInteger(idx) ? p.data.rowData[idx] : null;
          entry = (byIdx && (!mint || byIdx.tokenAddress === mint))
            ? byIdx
            : (mint ? p.data.rowData.find((r) => r?.tokenAddress === mint) : byIdx);
        } else if (p.devAddress || p.tokenAddress) {
          entry = p;
        }
        if (entry && typeof entry === "object") {
          const dev = validAddr(entry.devAddress) || validAddr(entry.creator);
          const funder = validAddr(entry.devFundTxnFromAddress) || validAddr(entry.devFundFromAddress);
          const pair = validAddr(entry.itemKey) || validAddr(entry.pairAddress);
          if (dev || funder || pair) return { dev, funder, pair };
        }
      }
    }
    return { dev: null, funder: null, pair: null };
  }

  function findTerminalTradeRowData(el) {
    let cur = getFiber(el);
    for (let depth = 0; cur && depth < 8; depth++, cur = cur.return) {
      const p = cur.memoizedProps;
      if (Array.isArray(p?.rowData)) return p.rowData;
      if (Array.isArray(p?.data?.rowData)) return p.data.rowData;
    }
    return null;
  }

  function extractTerminalHolderFallback(row) {
    const solLink = row.querySelector('a[href*="solscan.io/account/"]');
    const probes = [row, row.firstElementChild, solLink].filter(Boolean);
    const rowIdxAttr = row.getAttribute("data-index");
    const rowIdx = rowIdxAttr != null && rowIdxAttr !== "" ? Number(rowIdxAttr) : NaN;
    for (const el of probes) {
      let cur = getFiber(el);
      for (let depth = 0; cur && depth < 14; depth++, cur = cur.return) {
        const p = cur.memoizedProps;
        if (!p || typeof p !== "object") continue;
        const idx = Number.isInteger(p.index) ? p.index : (Number.isInteger(rowIdx) ? rowIdx : null);
        const entry = Array.isArray(p.data?.rowData) && idx !== null
          ? p.data.rowData[idx]
          : Array.isArray(p.rowData) && idx !== null
            ? p.rowData[idx]
            : Array.isArray(p.data?.items) && idx !== null
              ? p.data.items[idx]
              : (p.holder ?? p.trader ?? p.buyer ?? p.earlyBuyer ?? p.item ?? p.row ?? null);
        if (entry && typeof entry === "object") {
          const isLp = Boolean(entry.isLp || entry.specialAccountType === "lp");
          const wallet = validAddr(entry.address) || validAddr(entry.walletAddress) || validAddr(entry.maker) || validAddr(entry.makerAddress);
          const metrics = isLp ? null : parseHolderMetrics(entry, p.pair ?? p.token ?? null);
          if (isLp || wallet) return { wallet: isLp ? null : wallet, isLp, metrics, sourceFiber: cur, sourceProps: p };
        }
      }
    }
    return { wallet: null, isLp: false };
  }

  function scanTerminalSecurityDa() {
    for (const sec of document.querySelectorAll('[data-slot="section-collapsible"]')) {
      const nodes = sec.querySelectorAll('button, span, div[role="button"], [data-sx-da-probe]');
      for (const el of nodes) {
        if (!el.hasAttribute("data-sx-da-probe") && !(el.textContent && el.textContent.trim().startsWith("DA:"))) continue;
        let cur = getFiber(el);
        for (let depth = 0; cur && depth < 8; depth++, cur = cur.return) {
          const p = cur.memoizedProps;
          if (p && p.shortcut === "DA:" && validAddr(p.address)) {
            setOrDel(el, "data-sx-dev", p.address);
            setOrDel(el, "data-sx-funder", validAddr(p.devFundFromAddress));
            break;
          }
        }
      }
    }
  }

  function scanTerminal() {
    for (const item of document.querySelectorAll('span[data-trenches-item^="SOLANA:"]')) {
      const key = item.getAttribute("data-trenches-item") || "";
      const prevKey = item.dataset.sxTrenchesScanned || "";
      const tries = prevKey === key ? Number(item.dataset.sxTrenchesTries || "0") : 0;
      if (prevKey === key && (item.hasAttribute("data-sx-dev") || tries >= MAX_FIBER_RETRIES)) continue;
      const { dev, funder, pair } = extractTerminalTrenchesMeta(item);
      setOrDel(item, "data-sx-dev", dev);
      setOrDel(item, "data-sx-funder", funder);
      setOrDel(item, "data-sx-pair", pair);
      item.dataset.sxTrenchesScanned = key;
      item.dataset.sxTrenchesTries = String(tries + 1);
    }

    const openMint = extractLiveMint("terminal");
    if (openMint) ensureTapeMint(openMint);
    const tradesList = document.querySelector('div[data-testid="virtualized-trades-list"]');
    if (tradesList) {
      const sharedRows = findTerminalTradeRowData(tradesList);
      if (openMint && Array.isArray(sharedRows) && sharedRows.length > 0) {
        const tradeLimit = Math.min(sharedRows.length, MAX_BACKING_TRADES);
        for (let i = 0; i < tradeLimit; i++) {
          const entry = sharedRows[i];
          if (!entry || typeof entry !== "object") continue;
          if (i === 0) {
            const mcUsd = toNum(entry.marketCapUsd ?? entry.marketCap ?? entry.mcUsd);
            if (mcUsd && mcUsd > 0) latestTapeMcUsd = Math.round(mcUsd * 100) / 100;
            const mcSol = toNum(entry.marketCapSol ?? entry.mcSol);
            if (mcSol && mcSol > 0) latestTapeMcSol = Math.round(mcSol * 100) / 100;
          }
          const wallet = validAddr(entry.maker) || validAddr(entry.makerAddress) || validAddr(entry.walletAddress);
          const side = typeof entry.side === "string" ? entry.side.toLowerCase() : null;
          if (wallet && (side === "buy" || side === "sell")) {
            const txKey = entry.txnHash || entry.signature || entry.id
              || (entry.timestamp ? `${wallet}:${side}:${entry.timestamp}:${entry.amountInQuote ?? ""}` : null);
            const usdAmt = toNum(entry.amountInUsd ?? entry.usdAmount);
            const explicitSol = toNum(entry.solAmount ?? entry.amountInSol ?? entry.totalSol);
            const quoteAmt = toNum(entry.amountInQuote ?? entry.quoteAmount);
            const solAmt = resolveSolFromQuote(explicitSol, quoteAmt, usdAmt, entry, null);
            recordTradeTick(openMint, txKey, wallet, side, solAmt, usdAmt, entry.timestamp);
          }
        }
      }
      for (const row of tradesList.querySelectorAll('div[data-trade-shell="true"][data-index]')) {
        const idx = Number(row.getAttribute("data-index"));
        const rows = sharedRows || findTerminalTradeRowData(row);
        const entry = rows && Number.isInteger(idx) ? rows[idx] : null;
        const wallet = validAddr(entry?.maker) || validAddr(entry?.makerAddress) || validAddr(entry?.walletAddress);
        const side = typeof entry?.side === "string" ? entry.side.toLowerCase() : null;
        setOrDel(row, "data-sx-wallet", wallet);
        setOrDel(row, "data-sx-side", side);
        if (openMint) {
          if (idx === 0) {
            const mcUsd = toNum(entry?.marketCapUsd ?? entry?.marketCap ?? entry?.mcUsd) ?? parseCompactUsd(row.textContent);
            if (mcUsd && mcUsd > 0) latestTapeMcUsd = Math.round(mcUsd * 100) / 100;
            const mcSol = toNum(entry?.marketCapSol ?? entry?.mcSol);
            if (mcSol && mcSol > 0) latestTapeMcSol = Math.round(mcSol * 100) / 100;
          }
          if (wallet && (side === "buy" || side === "sell")) {
            const txKey = entry?.txnHash || entry?.signature || entry?.id
              || (entry?.timestamp ? `${wallet}:${side}:${entry.timestamp}:${entry.amountInQuote ?? ""}` : null);
            const usdAmt = toNum(entry?.amountInUsd ?? entry?.usdAmount);
            const explicitSol = toNum(entry?.solAmount ?? entry?.amountInSol ?? entry?.totalSol);
            const quoteAmt = toNum(entry?.amountInQuote ?? entry?.quoteAmount);
            const solAmt = resolveSolFromQuote(explicitSol, quoteAmt, usdAmt, entry, null);
            recordTradeTick(openMint, txKey, wallet, side, solAmt, usdAmt, entry?.timestamp);
          }
        }
      }
    }

    const liveHolders = new Map();
    const seenBackingFibers = new Set();
    const seenContainers = new Set();
    let pairMcSol = null;
    let pairMcUsd = null;
    for (const row of document.querySelectorAll('div[style*="height: 48px"], div[style*="height:48px"]')) {
      if (row.style.position !== "absolute") continue;
      if (row.querySelector('img[src*="thumbnails.padre.gg/SOLANA-"]')) continue;
      const holderParent = row.parentElement;
      if (holderParent && !seenContainers.has(holderParent)) {
        seenContainers.add(holderParent);
        const backing = extractBackingListHolders(row, liveHolders, seenBackingFibers);
        if (backing.pairMcSol && !pairMcSol) pairMcSol = backing.pairMcSol;
        if (backing.pairMcUsd && !pairMcUsd) pairMcUsd = backing.pairMcUsd;
      }
      const domLink = row.querySelector('a[aria-label="Open in Solscan"][href^="https://solscan.io/account/"]');
      const { wallet, isLp, metrics: fiberMetrics } = readMemoizedRowFiber(row, row, extractTerminalHolderFallback);
      const domWallet = domLink ? validAddr(String(domLink.getAttribute("href") ?? "").match(/\/account\/([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1]) : null;
      const effWallet = domWallet || (isLp ? null : wallet);
      const metrics = effWallet ? mergeHolderMetrics(fiberMetrics, extractDomRowMetrics(row)) : null;
      if (effWallet && metrics) {
        liveHolders.set(effWallet, mergeHolderMetrics(metrics, liveHolders.get(effWallet)));
        if (metrics.pairMcSol && !pairMcSol) pairMcSol = metrics.pairMcSol;
        if (metrics.pairMcUsd && !pairMcUsd) pairMcUsd = metrics.pairMcUsd;
      }
      if (domLink) {
        setOrDel(row, "data-sx-wallet", null);
        setOrDel(row, "data-sx-lp", null);
        continue;
      }
      setOrDel(row, "data-sx-wallet", isLp ? null : wallet);
      setOrDel(row, "data-sx-lp", isLp ? "1" : null);
    }

    scanTerminalSecurityDa();
    emitLiveMarket("terminal", liveHolders, pairMcSol, pairMcUsd);
  }

  /* ---------- TradingView chart marker bridge ---------- */

  const chartShapes = new Map(); // bounded to MAX_CHART_SHAPES: id -> { handle, key }
  let chartMint = null;
  let lastChart = null;

  function findActiveChart(site) {
    if (SX_DEV_SIM && document.documentElement?.dataset?.sxSimHost && window.__sxMockChart) return window.__sxMockChart;
    const iframe = document.querySelector('iframe[title="Financial Chart"]');
    if (!iframe) return null;
    try {
      const cw = iframe.contentWindow;
      if (cw?.tradingViewApi && typeof cw.tradingViewApi.activeChart === "function") return cw.tradingViewApi.activeChart();
      if (cw?.TradingViewApi && typeof cw.TradingViewApi.activeChart === "function") return cw.TradingViewApi.activeChart();
    } catch (err) {
      void err;
    }
    if (site === "axiom") {
      let cur = getFiber(iframe.parentElement);
      for (let depth = 0; cur && depth < 6; depth++, cur = cur.return) {
        let hook = cur.memoizedState;
        for (let hi = 0; hook && hi < 12; hi++, hook = hook.next) {
          const ref = hook.memoizedState?.current;
          if (ref && typeof ref.activeChart === "function") {
            try { return ref.activeChart(); } catch (err) { void err; }
          }
        }
      }
    }
    return null;
  }

  function removeShapeHandle(chart, handle) {
    if (!handle) return;
    try {
      if (typeof handle.remove === "function") handle.remove();
      else if (chart && typeof chart.removeEntity === "function") chart.removeEntity(handle);
    } catch (err) {
      void err;
    }
  }

  function clearChartShapes(chart) {
    for (const entry of chartShapes.values()) removeShapeHandle(chart, entry.handle);
    chartShapes.clear();
  }

  function applyExecutionShape(shape, m) {
    if (!shape) return;
    try {
      shape.setDirection?.(m.side === "buy" ? "buy" : "sell");
      shape.setTime?.(Math.floor(Number(m.timeSec) || Math.floor(Date.now() / 1000)));
      shape.setText?.(String(m.text || "snitchx"));
      shape.setTooltip?.(String(m.tooltip || m.text || "snitchx"));
      shape.setArrowColor?.(m.color || (m.side === "sell" ? "#ff4757" : "#2b5cff"));
      shape.setTextColor?.("#ffffff");
      shape.setFont?.("11px IBM Plex Sans, system-ui, sans-serif");
      shape.setArrowHeight?.(8);
    } catch (err) {
      void err;
    }
  }

  function syncChart(payload) {
    const site = currentSite();
    const chart = site ? findActiveChart(site) : null;
    if (!payload?.enabled || !payload?.mint || payload.mint !== chartMint || chart !== lastChart) {
      clearChartShapes(lastChart || chart);
      chartMint = payload?.mint ?? null;
      lastChart = chart;
    }
    if (!payload?.enabled || !payload?.mint || !chart || typeof chart.createExecutionShape !== "function") return;
    const markers = (Array.isArray(payload.markers) ? payload.markers : []).slice(0, MAX_CHART_SHAPES);
    const keep = new Set(markers.map((m) => m.id));
    for (const [id, entry] of [...chartShapes.entries()]) {
      if (!keep.has(id)) {
        removeShapeHandle(chart, entry.handle);
        chartShapes.delete(id);
      }
    }
    for (const m of markers) {
      const key = `${m.timeSec}|${m.side}|${m.text}`;
      const existing = chartShapes.get(m.id);
      if (existing && existing.key === key) continue;
      if (existing) {
        removeShapeHandle(chart, existing.handle);
        chartShapes.delete(m.id);
      }
      if (chartShapes.size >= MAX_CHART_SHAPES) break;
      try {
        const res = chart.createExecutionShape();
        if (res && typeof res.then === "function") {
          const targetMint = chartMint;
          res.then((shape) => {
            if (targetMint !== chartMint || !keep.has(m.id)) {
              removeShapeHandle(chart, shape);
              return;
            }
            applyExecutionShape(shape, m);
            chartShapes.set(m.id, { handle: shape, key });
          }).catch((err) => { void err; });
        } else if (res) {
          applyExecutionShape(res, m);
          chartShapes.set(m.id, { handle: res, key });
        }
      } catch (err) {
        void err;
      }
    }
  }

  /* ---------- Cross-world event listeners ---------- */

  const root = document.documentElement;
  if (!root) return;

  root.addEventListener("sx:bridge-scan", () => {
    const site = currentSite();
    if (site === "axiom") scanAxiom();
    else if (site === "terminal") scanTerminal();
  });

  root.addEventListener("sx:chart-sync", () => {
    const raw = root.dataset.sxChartPayload;
    delete root.dataset.sxChartPayload;
    if (!raw) return;
    let payload = null;
    try { payload = JSON.parse(raw); } catch (err) { void err; return; }
    syncChart(payload);
  });
})();
