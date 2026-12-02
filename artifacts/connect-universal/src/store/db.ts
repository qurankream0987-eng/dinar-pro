/**
 * Connect-scoped persistence. Nothing here references JassimAI's own tables: the engine owns its
 * schema and can be embedded beside them without touching them.
 *
 * Migration policy: additive only, in the Connect database, guarded by a column check so an older
 * Connect database keeps working. No other module's schema is read or written.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  site_url TEXT NOT NULL,
  hostname TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  protocol TEXT NOT NULL,
  status TEXT NOT NULL,
  platform TEXT,
  discovery_digest TEXT NOT NULL,
  report_json TEXT NOT NULL,
  oauth_json TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_connections_tenant ON connections(tenant_id);

CREATE TABLE IF NOT EXISTS capabilities (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  access TEXT NOT NULL,
  risk TEXT NOT NULL,
  input_schema TEXT NOT NULL,
  output_schema TEXT,
  scopes TEXT NOT NULL,
  cost TEXT NOT NULL,
  version TEXT NOT NULL,
  digest TEXT NOT NULL,
  verification TEXT NOT NULL,
  confidence REAL NOT NULL,
  evidence TEXT NOT NULL,
  operation TEXT NOT NULL,
  reversible INTEGER NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'OPENAPI',
  meta_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(connection_id, key)
);
CREATE INDEX IF NOT EXISTS idx_capabilities_tenant ON capabilities(tenant_id);
CREATE INDEX IF NOT EXISTS idx_capabilities_conn ON capabilities(tenant_id, connection_id);

CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  capability_key TEXT NOT NULL,
  status TEXT NOT NULL,
  granted_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(connection_id, capability_key)
);

CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_secrets_connection ON secrets(connection_id, kind);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  capability_key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  args_digest TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  capability_key TEXT NOT NULL,
  actor_id TEXT,
  status TEXT NOT NULL,
  provider_status INTEGER,
  verification TEXT,
  error_code TEXT,
  args_digest TEXT,
  idempotency_key TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_executions_tenant ON executions(tenant_id, started_at);

CREATE TABLE IF NOT EXISTS idempotency (
  tenant_id TEXT NOT NULL,
  key TEXT NOT NULL,
  capability_key TEXT NOT NULL,
  args_digest TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, key)
);

CREATE TABLE IF NOT EXISTS audit (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  connection_id TEXT,
  capability_key TEXT,
  detail TEXT,
  outcome TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit(tenant_id, at);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, window_start)
);

-- ── commerce (v0.3) ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS commerce_merchants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  domain TEXT NOT NULL,
  logo_json TEXT NOT NULL,
  verified INTEGER NOT NULL,
  verification_method TEXT NOT NULL,
  source TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_commerce_merchants_tenant ON commerce_merchants(tenant_id);

CREATE TABLE IF NOT EXISTS commerce_products (
  tenant_id TEXT NOT NULL,
  merchant_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_json TEXT NOT NULL,
  digest TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, merchant_id, product_id)
);

CREATE TABLE IF NOT EXISTS commerce_carts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS commerce_cart_items (
  id TEXT PRIMARY KEY,
  cart_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  merchant_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  unit_amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(cart_id, merchant_id, product_id, variant_id)
);

CREATE TABLE IF NOT EXISTS commerce_checkouts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  cart_id TEXT NOT NULL,
  merchant_id TEXT NOT NULL,
  state TEXT NOT NULL,
  session_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_commerce_checkouts_tenant ON commerce_checkouts(tenant_id, cart_id);

CREATE TABLE IF NOT EXISTS commerce_orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  merchant_id TEXT NOT NULL,
  checkout_id TEXT NOT NULL,
  provider_order_id TEXT,
  confirmed INTEGER NOT NULL,
  state TEXT NOT NULL,
  order_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(checkout_id)
);
CREATE INDEX IF NOT EXISTS idx_commerce_orders_tenant ON commerce_orders(tenant_id, user_id);

CREATE TABLE IF NOT EXISTS commerce_idempotency (
  tenant_id TEXT NOT NULL,
  key TEXT NOT NULL,
  operation TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, key, operation)
);
`;

const MIGRATIONS: { table: string; column: string; definition: string }[] = [
  { table: "capabilities", column: "protocol", definition: "TEXT NOT NULL DEFAULT 'OPENAPI'" },
  { table: "capabilities", column: "meta_json", definition: "TEXT" },
];

function hasColumn(db: Db, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((row) => row.name === column);
}

/** Applies only additive column migrations inside the Connect database. Idempotent. */
export function migrate(db: Db): { applied: string[] } {
  const applied: string[] = [];
  for (const migration of MIGRATIONS) {
    if (hasColumn(db, migration.table, migration.column)) continue;
    db.exec(`ALTER TABLE ${migration.table} ADD COLUMN ${migration.column} ${migration.definition}`);
    applied.push(`${migration.table}.${migration.column}`);
  }
  return { applied };
}

export function openDatabase(file = process.env.CONNECT_DB ?? "data/connect.db"): Db {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Fresh in-memory database for tests and the acceptance scenario. */
export function openTestDatabase(): Db {
  const db = new Database(":memory:");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}
