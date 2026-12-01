/**
 * Publishes this package to the independent branch as an additive commit.
 *
 *   GH_TOKEN=$(gh auth token) bun run scripts/push-branch.ts
 *
 * The commit is built with the Git Data API on top of the Connect branch: no clone of the full
 * repository, no change to any existing file, no work on main.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const REPO = process.env.PUSH_REPO ?? "qurankream0987-eng/dinar-pro";
// The Connect work lives on this branch; the package is added on top of it, never replacing it.
const BASE_BRANCH = process.env.PUSH_BASE ?? "claude/jassim-connect-universal-engine";
const BASE_SHA = process.env.PUSH_BASE_SHA ?? "";
const BRANCH = process.env.PUSH_BRANCH ?? "freebuff/jassim-connect-universal";
const PREFIX = process.env.PUSH_PREFIX ?? "artifacts/connect-universal";
const MESSAGE = process.env.PUSH_MESSAGE ?? "feat(connect): universal self-discovery engine";
const ROOT = join(import.meta.dir, "..");

const token = process.env.GH_TOKEN;
if (!token) throw new Error("GH_TOKEN is required");

const SKIP = new Set(["node_modules", "data", ".git", ".recon", "coverage"]);

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "user-agent": "jassim-connect-publisher",
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${path}: ${text.slice(0, 300)}`);
  return text ? (JSON.parse(text) as T) : ({} as T);
}

async function collect(dir: string, files: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir)) {
    if (SKIP.has(entry) || entry === ".env") continue;
    const full = join(dir, entry);
    const info = await stat(full);
    if (info.isDirectory()) await collect(full, files);
    else if (info.isFile()) files.push(full);
  }
  return files;
}

// Branch names contain a slash: the ref path segment must be encoded as one value.
const refPath = (branch: string) => `/repos/${REPO}/git/ref/heads/${encodeURIComponent(branch)}`;

// If the target branch already exists, extend it: the new commit's parent is its tip, so the
// branch only moves forward (fast-forward). Otherwise start from the Connect base.
let existingTip = "";
try {
  const existing = await api<{ object: { sha: string } }>(refPath(BRANCH));
  existingTip = existing.object.sha;
} catch {
  existingTip = "";
}

const baseSha = existingTip || BASE_SHA || (await api<{ object: { sha: string } }>(refPath(BASE_BRANCH))).object.sha;
const baseCommit = await api<{ tree: { sha: string } }>(`/repos/${REPO}/git/commits/${baseSha}`);

const files = (await collect(ROOT)).filter((file) => !file.endsWith("bun.lockb")).sort();
const tree: { path: string; mode: string; type: string; sha: string }[] = [];
for (const file of files) {
  const content = await readFile(file, "utf8");
  const blob = await api<{ sha: string }>(`/repos/${REPO}/git/blobs`, {
    method: "POST",
    body: JSON.stringify({ content: Buffer.from(content, "utf8").toString("base64"), encoding: "base64" }),
  });
  const path = `${PREFIX}/${relative(ROOT, file).split(sep).join("/")}`;
  tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
}

const newTree = await api<{ sha: string }>(`/repos/${REPO}/git/trees`, {
  method: "POST",
  body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree }),
});

const commit = await api<{ sha: string; html_url: string }>(`/repos/${REPO}/git/commits`, {
  method: "POST",
  body: JSON.stringify({
    message: MESSAGE,
    tree: newTree.sha,
    parents: [baseSha],
  }),
});

if (existingTip) {
  await api(`/repos/${REPO}/git/refs/heads/${BRANCH}`, {
    method: "PATCH",
    body: JSON.stringify({ sha: commit.sha, force: false }),
  });
} else {
  await api(`/repos/${REPO}/git/refs`, {
    method: "POST",
    body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: commit.sha }),
  });
}

console.log(
  JSON.stringify(
    {
      repo: REPO,
      branch: BRANCH,
      files: tree.length,
      commit: commit.sha,
      branchUrl: `https://github.com/${REPO}/tree/${BRANCH}`,
      base: baseSha,
    },
    null,
    2,
  ),
);
