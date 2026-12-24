/**
 * After a release, a page opened before it still names the old built files, and they are gone from the
 * server. A part of the app that loads later then fails for good: React keeps the failed import, so
 * only a page load gets the new names. (Owner's report, 2026-12-24.)
 */
const MISSING_FILE =
  /dynamically imported module|importing a module script failed|unable to preload css|module script failed|ChunkLoadError/iu;
const KEY = "jassim-stale-build-reload";
/** One automatic reload in this time; if it did not help, the person sees the message instead of a loop. */
const ONCE_WITHIN_MS = 60_000;

export const isMissingBuiltFile = (error: unknown) => MISSING_FILE.test(error instanceof Error ? `${error.name} ${error.message}` : String(error));

type Env = { online: boolean; now: number; storage: Pick<Storage, "getItem" | "setItem">; reload: () => void };
const browser = (): Env => ({ online: navigator.onLine !== false, now: Date.now(), storage: window.sessionStorage, reload: () => window.location.reload() });

/** Reloads the page once for a file the release removed. Returns whether it did. */
export function reloadForNewBuild(error: unknown, env?: Env): boolean {
  if (!isMissingBuiltFile(error)) return false;
  try {
    const { online, now, storage, reload } = env ?? browser();
    // Offline the same error only means «no connection»; a reload would lose the page.
    if (!online) return false;
    const last = Number(storage.getItem(KEY) ?? 0);
    if (now - last < ONCE_WITHIN_MS) return false;
    storage.setItem(KEY, String(now));
    reload();
    return true;
  } catch {
    // Without session storage a loop could not be stopped, so nothing reloads by itself.
    return false;
  }
}
