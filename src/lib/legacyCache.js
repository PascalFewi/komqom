/**
 * One-time cleanup of caches from the explore era.
 *
 * Segment details used to be cached in localStorage under "seg:<id>" with a
 * 30-day TTL. That cache is gone — details now live in D1 and arrive with the
 * segment list — but old entries can still occupy megabytes of a returning
 * user's quota, so they are swept once on startup.
 */

const LEGACY_PREFIXES = ['seg:'];
const PURGE_FLAG = 'komqom_legacy_purged_v1';

export function purgeLegacyCaches() {
  try {
    if (localStorage.getItem(PURGE_FLAG)) return 0;

    const stale = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && LEGACY_PREFIXES.some((p) => key.startsWith(p))) stale.push(key);
    }

    stale.forEach((key) => localStorage.removeItem(key));
    localStorage.setItem(PURGE_FLAG, '1');
    return stale.length;
  } catch {
    // Private mode or a full quota — nothing here is worth failing startup for.
    return 0;
  }
}
