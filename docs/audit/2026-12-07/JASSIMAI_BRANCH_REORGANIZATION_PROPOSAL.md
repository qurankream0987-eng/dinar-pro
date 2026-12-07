# JassimAI — Branch reorganization proposal (NOT executed)

## 1. Facts this proposal is based on
- 157 remote branches.
  - 96 are fully contained in integration.
  - 36 had their content re-landed in integration.
  - 22 hold unique files (exact list: `JASSIMAI_UNIQUE_WORK_BRANCHES.md`; an earlier count of 25 wrongly included main, release and the baseline).
- `main` is one commit (`b1b20e5`, 2026-10-26) and has never advanced. GitHub activity shows only its creation. All 903 integration commits descend from it, so `main` can be **fast-forwarded**: no merge, no conflict.
- `release/jassimai-1.0` (`0d781aa`) is an ancestor of integration, 28 commits behind it.
- Production deploys from `claude/jassim-connect-universal-engine` (`ca942a8`), a feature branch. This is the most dangerous structural issue.

## 2. Target structure

```
main                       ← only owner-approved, released code (fast-forward from release)
 └─ release/jassimai-1.0   ← release candidate; fast-forward from integration at acceptance points
     └─ integration/jassimai-1.0  (today: claude/jassimai-1.0-integration) ← single authoritative dev line
          ├─ task/<agent>-<topic>  ← short-lived; one owner each; merged by PR into integration; deleted after
archive/*                  ← immutable tags (not branches) for preserved history
```

Rules:
1. **One writer per area at a time.** The owner assigns file areas; overlapping tasks wait.
2. Task branches are cut from the current integration head and merged by PR with the test evidence attached. The PR is merged by the integration owner (today: Google), never by the task agent.
3. Only the owner promotes integration → release → main, always by fast-forward.
4. **Migrations:** only integration assigns migration numbers. A task branch that needs one claims the next number in its PR. This prevents the 0045, 0084 and 0087 collisions seen today.
5. Production deploys only from `main` (or a release tag), manually, after a staging rehearsal.
6. No agent force-pushes or deletes branches. Deletion only after the archive tag exists and the owner approves.

## 3. Deferred work: one archive branch or tags?
Recommendation: **do not create a dumping-ground `archive/deferred-features` branch.**

- Deferred code inside integration stays there, disabled (see the deferred inventory, section A). Extracting it would require rewriting migrations and would break existing databases.
- Deferred work outside integration is preserved by **annotated tags** on each branch tip. Tags are immutable, keep full history and cost nothing:
  - `archive/freebuff-connect-universal`;
  - `archive/agent-commerce-build`;
  - `archive/google-payment-engine`;
  - `archive/freebuff-product-options-pdf`;
  - `archive/claude-smart-ads`, plus the ads docs branches.
- If the owner prefers one browsable place: create `archive/deferred-features` from integration and **merge** (never cherry-pick) the deferred branches into it with `-s ours` markers. Every original history stays reachable. This is optional and is not needed for preservation.

## 4. Proposed sequence (each step needs owner approval)
1. Freeze: no new branches except task branches.
2. Create annotated archive tags for every UNIQUE and UNIQUE-* branch (22), and for every branch to be removed.
3. Rename `claude/jassimai-1.0-integration` to `integration/jassimai-1.0`. **Do this only after Google finishes its current stage**, because Google is working on the current name. Alternatively keep the name; the name matters less than the rule.
4. Decide on Free's `freebuff/product-options`.
   - Product options 1c/1d are 1.0 scope (conversation-managed options).
   - Integrate them through a task branch rebased on integration, with the PDF migration renumbered to 0090+ and kept behind `DINAR_CATALOG_IMPORT`.
   - Must not overlap Google's files.
5. Switch the Production service source from the feature branch to `main` and turn off auto-deploy (a Railway change; owner approval).
6. Once 1.0 is accepted: fast-forward release, then fast-forward main. Tag `v1.0.0`.
7. Delete the 96 MERGED and 36 CONTENT-PRESENT branches **only after** step 2 and the owner's approval. GitHub keeps commits reachable through the tags.

## 5. Which existing branches to keep live
- **Keep:** `main`, `release/jassimai-1.0`, `claude/jassimai-1.0-integration`, `freebuff/product-options` (active).
- **Keep for now:** `claude/jassim-connect-universal-engine`, because Production builds from it.
- Everything else becomes an archive tag, then an approval-gated deletion.
