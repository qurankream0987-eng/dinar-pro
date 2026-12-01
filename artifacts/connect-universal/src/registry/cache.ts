/**
 * Registry cache.
 *
 * Search results are cached per tenant for a short TTL so a conversation can ask the same question
 * three times without three SQL round trips. The cache is invalidated by an explicit revision bump
 * whenever grants, capabilities or connections change — never by hoping the TTL is short enough.
 *
 * The cache is in-process: a second process has its own copy, which is why the revision is also
 * part of the cursor. A stale cursor resolves to a fresh first page instead of silently skipping
 * rows that moved.
 */
export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class RegistryCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();
  private readonly revisions = new Map<string, number>();

  constructor(private readonly ttlMs = 30_000, private readonly maxEntries = 500) {}

  /** Monotonic per-tenant revision: changes on any mutation that can alter search output. */
  revision(tenantId: string): number {
    return this.revisions.get(tenantId) ?? 1;
  }

  bump(tenantId: string): number {
    const next = (this.revisions.get(tenantId) ?? 1) + 1;
    this.revisions.set(tenantId, next);
    this.invalidate(tenantId);
    return next;
  }

  get<T>(tenantId: string, key: string): T | null {
    const entry = this.entries.get(this.entryKey(tenantId, key));
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(this.entryKey(tenantId, key));
      return null;
    }
    return entry.value as T;
  }

  set<T>(tenantId: string, key: string, value: T): void {
    if (this.entries.size >= this.maxEntries) {
      // Bounded memory: drop the oldest entry (Map preserves insertion order).
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(this.entryKey(tenantId, key), { value, expiresAt: Date.now() + this.ttlMs });
  }

  invalidate(tenantId: string): void {
    const prefix = `${tenantId}:`;
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key);
  }

  size(): number {
    return this.entries.size;
  }

  private entryKey(tenantId: string, key: string): string {
    return `${tenantId}:${key}`;
  }
}
