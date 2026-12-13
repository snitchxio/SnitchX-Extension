/*
 * Automatic unlock gate.
 *
 * The host page decides which coin the HUD opens (its URL and token links), so
 * a script on the page must not be able to steer the HUD from coin to coin and
 * spend daily unlocks. Automatic unlocks therefore require a real user
 * activation, read by the content script in its isolated world (trusted events
 * and navigator.userActivation) and sent over the extension's runtime port.
 * The manual Unlock control is not affected.
 */
export const AUTO_UNLOCK_MAX_PER_MIN = 24;

/**
 * resolvePageMint may paint a cached coin before its resolve returns, and that fast-paint scan carries the
 * page change's single grant. Only what is left of it (nothing, if an automatic path already spent it) may
 * pass on to the resolved coin: one grant, one unlock.
 */
export function grantLeftAfterFastPaint({ fastPainted, fastMint, scan, grant }) {
  if (!fastPainted) return grant === true;
  return Boolean(scan && scan.mint === fastMint && scan.autoGrant === true);
}

export function createAutoUnlockGate({ nowMs = () => Date.now(), maxPerMinute = AUTO_UNLOCK_MAX_PER_MIN } = {}) {
  let spentActivationId = 0;
  let pendingActivationId = 0;
  let firstActivationId = 0;
  let firstActivationSpent = false;
  const spends = [];

  const toId = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

  /** Backstop whatever the grants say: at most `maxPerMinute` automatic unlocks per rolling minute. */
  function takeSpendSlot() {
    const now = nowMs();
    while (spends.length && now - spends[0] >= 60_000) spends.shift();
    if (spends.length >= maxPerMinute) return false;
    spends.push(now);
    return true;
  }

  return {
    takeSpendSlot,
    /** True while `rawId` is a real activation that has not yet paid for an automatic unlock. */
    isUnspentActivation(rawId) {
      const id = toId(rawId);
      return id > 0 && id > spentActivationId;
    },
    /**
     * May the open coin be unlocked without a click? Re-opening a coin unlocked today is free. Otherwise the
     * scan's grant (set by a user action or activation) is used up once, within the rate cap.
     */
    mayAutoSpend(scan, mint, unlockedToday) {
      if (!mint) return false;
      if (unlockedToday) return true;
      if (!scan || scan.mint !== mint || scan.autoGrant !== true) return false;
      if (!takeSpendSlot()) return false;
      scan.autoGrant = false;
      if (pendingActivationId > 0) {
        spentActivationId = Math.max(spentActivationId, pendingActivationId);
        pendingActivationId = 0;
      }
      if (firstActivationId > 0 && spentActivationId >= firstActivationId) {
        firstActivationSpent = true;
      }
      return true;
    },
    /**
     * A page-driven coin change may auto-unlock only with an active, not-yet-spent user activation.
     * The activation stays unspent until `mayAutoSpend` actually spends an unlock (so an initial
     * pair-address candidate before React mounts the real mint does not burn the click's grant).
     */
    grantForPageChange(activation) {
      const id = toId(activation?.id);
      if (activation?.active !== true || id === 0 || id <= spentActivationId) return false;
      pendingActivationId = Math.max(pendingActivationId, id);
      return true;
    },
    /** The page loaded on a coin with no activation: its first real activation grants that one coin, once. */
    grantForFirstActivation(rawId) {
      const id = toId(rawId);
      if (firstActivationSpent || id === 0 || id <= spentActivationId) return false;
      firstActivationId = id;
      pendingActivationId = Math.max(pendingActivationId, id);
      return true;
    },
  };
}
