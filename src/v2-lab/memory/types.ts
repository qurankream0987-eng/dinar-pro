export type MemoryTier = "SHORT_TERM" | "LONG_TERM_FACT" | "NOTE";

export type MemorySource =
  | "USER_TURN"
  | "ASSISTANT_TURN"
  | "EXPLICIT_FACT"
  | "USER_CORRECTION"
  | "USER_NOTE";

export type MemoryStatus = "ACTIVE" | "SUPERSEDED" | "FORGOTTEN";

export interface MemoryEntry {
  id: string;
  userId: string;
  tier: MemoryTier;
  source: MemorySource;
  /** Required for SHORT_TERM entries; optional provenance for long-term facts & notes. */
  conversationId: string | null;
  /** Optional normalized topic key used for upsert/superseding long-term facts. */
  topicKey: string | null;
  /** Human-readable text (already privacy-checked; never contains secrets/PII). */
  content: string;
  /** Pre-normalized tokens for fast deterministic keyword recall. */
  tokens: string[];
  tags: string[];
  /** Explicit user facts start at 1.0; conversational turns default to 0.7. */
  confidence: number;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date | null;
  status: MemoryStatus;
  /** Points to the newer entry when this entry was superseded by a correction. */
  supersededById?: string | null;
}

export interface AddTurnInput {
  userId: string;
  conversationId: string;
  role: "USER" | "ASSISTANT";
  content: string;
  now?: Date;
  tags?: string[];
}

export interface SaveFactInput {
  userId: string;
  topicKey: string;
  content: string;
  conversationId?: string | null;
  source?: "EXPLICIT_FACT" | "USER_CORRECTION";
  tags?: string[];
  confidence?: number;
  now?: Date;
}

export interface SaveNoteInput {
  userId: string;
  content: string;
  tags?: string[];
  conversationId?: string | null;
  now?: Date;
}

export interface MemoryQuery {
  userId: string;
  /** Optional keyword(s) or Arabic/English phrase. */
  keyword?: string;
  /** Optional conversation scope (required to include SHORT_TERM turns of that chat). */
  conversationId?: string | null;
  /** Restrict to specific memory tiers. */
  tiers?: MemoryTier[];
  /** Inclusive start date. */
  from?: Date | null;
  /** Exclusive end date. */
  to?: Date | null;
  /** Maximum results to return (clamped to [1, 50]). */
  limit?: number;
  /** Reference time for recency decay and expiry checks. */
  now?: Date;
}

export interface MemoryRecallResult {
  entry: MemoryEntry;
  score: number;
  matchedTokens: string[];
}

/**
 * Storage boundary interface so the host application can plug in Postgres/Drizzle,
 * SQLite, Redis, or any other persistence layer later without changing engine logic.
 */
export interface MemoryStore {
  put(entry: MemoryEntry): Promise<void>;
  getById(userId: string, id: string): Promise<MemoryEntry | null>;
  listByUser(userId: string, filter?: { tiers?: MemoryTier[]; includeInactive?: boolean }): Promise<MemoryEntry[]>;
  update(userId: string, id: string, patch: Partial<MemoryEntry>): Promise<MemoryEntry | null>;
  deleteConversationShortTerm(userId: string, conversationId: string): Promise<number>;
}

export interface MemoryEngineOptions {
  /** Max short-term turns kept per (userId, conversationId). Default: 30. */
  shortTermMaxTurns?: number;
  /** Short-term turn TTL in milliseconds. Default: 24 hours. */
  shortTermTtlMs?: number;
  /** Half-life in days used for recency decay scoring. Default: 14 days for turns, 365 for facts. */
  turnHalfLifeDays?: number;
  factHalfLifeDays?: number;
  /** Character budget for formatForPrompt(). Default: 1200. */
  promptMaxChars?: number;
  /** Injectable ID generator for deterministic tests. */
  idGenerator?: () => string;
}
