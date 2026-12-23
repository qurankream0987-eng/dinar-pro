/**
 * One chat turn asks the same question many times: every authority looks at "the latest lists of
 * this conversation" for itself. Inside a turn (and only there) these reads share one answer.
 *
 * Deliberately narrow. Remembered: a plain SELECT, outside a transaction, of the newest rows of
 * `ai_result_sets` or `ai_ui_blocks` for one conversation. Never remembered: reads by id, locked
 * reads, anything inside a transaction, any other table. Every statement of the turn that is not
 * a SELECT, and every transaction, forgets everything; an answer also expires after a second, so a
 * tap in another request is seen. Authorization and writes never depended on these reads: they
 * re-read their row under a lock.
 *
 * `DINAR_TURN_READ_MEMO=on` turns it on. Off, the pool is untouched.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { pool } from "@workspace/db";

const MAX_AGE_MS = 1_000;
const REMEMBERED =
  /^select [^;]+ from "(ai_result_sets|ai_ui_blocks)" where (?:\("\1"\."conversation_id" = \$1 and "\1"\."market_id" = \$2\)|"\1"\."conversation_id" = \$1) order by "\1"\."created_at" desc limit \$(\d+)$/u;

type Answer = { rows: unknown[] };
type Entry = { limit: number; at: number; answer: Promise<Answer> };
type Memo = { entries: Map<string, Entry>; openTransactions: number };
const memos = new AsyncLocalStorage<Memo>();

export const turnReadMemoEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_TURN_READ_MEMO === "on";

export function withTurnReadMemo<T>(work: () => Promise<T>): Promise<T> {
  if (!turnReadMemoEnabled()) return work();
  install();
  return memos.run({ entries: new Map(), openTransactions: 0 }, work);
}

let installed = false;
function install() {
  if (installed) return;
  installed = true;
  const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<Answer>;
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => Promise<{ release: (error?: unknown) => void }>;

  pool.query = ((...args: unknown[]) => {
    const memo = memos.getStore();
    if (!memo || typeof args.at(-1) === "function") return query(...args);
    const [config, values] = args as [string | { text?: string; values?: unknown[]; rowMode?: string }, unknown[] | undefined];
    const text = typeof config === "string" ? config : (config.text ?? "");
    const parameters = values ?? (typeof config === "string" ? undefined : config.values) ?? [];
    if (!/^\s*select\b/iu.test(text)) {
      memo.entries.clear();
      // A read that starts while the write is in flight may see the old row: forget again after it.
      return query(...args).finally(() => memo.entries.clear());
    }
    const match = memo.openTransactions === 0 ? REMEMBERED.exec(text) : null;
    if (!match || Number(match[2]) !== parameters.length) return query(...args);
    const limit = Number(parameters.at(-1));
    const key = JSON.stringify([text, typeof config === "string" ? "" : config.rowMode, parameters.slice(0, -1)]);
    const known = memo.entries.get(key);
    if (known && known.limit >= limit && Date.now() - known.at < MAX_AGE_MS) return known.answer.then((answer) => copy(answer, limit));
    const answer = query(...args);
    memo.entries.set(key, { limit, at: Date.now(), answer });
    answer.catch(() => memo.entries.delete(key));
    return answer.then((value) => copy(value, limit));
  }) as typeof pool.query;

  pool.connect = ((...args: unknown[]) => {
    const memo = memos.getStore();
    // pool.query itself connects with a callback; only a caller that keeps the client is a transaction.
    if (!memo || typeof args[0] === "function") return connect(...args);
    memo.openTransactions += 1;
    memo.entries.clear();
    const closed = () => {
      memo.openTransactions -= 1;
      memo.entries.clear();
    };
    return connect(...args).then(
      (client) => {
        const release = client.release;
        let done = false;
        client.release = (error?: unknown) => {
          if (!done) {
            done = true;
            closed();
          }
          return release.call(client, error);
        };
        return client;
      },
      (error) => {
        closed();
        throw error;
      },
    );
  }) as typeof pool.connect;
}

/** Callers may change the objects they get, so each one receives its own. */
const copy = (answer: Answer, limit: number): Answer => ({ ...answer, rows: structuredClone(answer.rows.slice(0, limit)) });
