# JassimAI 1.0 — Implementation Evidence Log

| Field | Value |
|---|---|
| Author | FreeBuff |
| Date | 2026-12-10 |
| Branch | `freebuff/jassimai-1.0-build` |
| Base | `origin/release/jassimai-1.0` `0d781aab` |
| Rule | Every entry states what ran, what it printed, and what is still unproven. |

---

## E-0 — Phase 0: isolated branch and baseline

| Item | Value |
|---|---|
| Command | `git switch -c freebuff/jassimai-1.0-build origin/release/jassimai-1.0` |
| Result | branch created on the release line; no file of the base changed |
| Libraries build | `tsc --build` at the repository root → **exit 0** |
| API typecheck | `tsc -p artifacts/api-server/tsconfig.json --noEmit` → **exit 0** |
| Note | the first attempt failed with `TS6305` and `@workspace/db` errors because the workspace libraries were not built. After `tsc --build` the same command was clean. This is a build-order fact, not a code defect |
| Not proven | no database, no browser, no provider key. Nothing is `RUNTIME_VERIFIED` |

Source commits reused in this phase: **none**. The baseline is the release line unchanged.

---

## E-1 — Phase 2.2: ad creative validation (AD-03)

| Item | Value |
|---|---|
| Gap it closes | `git grep -il creative` in `api-server/src`, `dinar/src`, `db/src` on `0d781aab` → **no match**. No creative module existed |
| New file | `artifacts/api-server/src/lib/ads/creative-validation.ts` |
| Why new (not reuse) | nothing to reuse; it is a pure rule set with no database, no network, no payment and no model |
| New test | `artifacts/api-server/test/ads-creative-validation.test.ts` |
| Test command | `node --test test/ads-creative-validation.test.ts` |
| Test result | **10 tests, 10 pass, 0 fail** |
| Typecheck | `tsc -p tsconfig.json --noEmit` → **exit 0** with the new module |
| Files modified | none |
| Migration | none |
| Payment | none; the module cannot charge and holds no price |
| Policy | no commercial rule is invented. The prohibited-claims list is a parameter and is **empty by default**; with a caller-supplied pattern it raises `PROHIBITED_CLAIM` |

What the rules enforce, and what they refuse to guess:

| Rule | Behaviour |
|---|---|
| Title | 3–60 characters after whitespace collapse |
| Body | optional, ≤ 240 characters |
| Character set | Arabic and Latin letters, digits, safe punctuation; HTML tags rejected |
| Links in text | rejected; the link belongs in the destination field |
| Phone numbers in text | rejected |
| Destination URL | `https` only, no credentials, no IP host, no `.local` / `.internal` host, valid domain, ≤ 500 characters |
| Photo placements | `HERO` and `SIDEBAR` require an image; text placements do not |
| Image facts | JPEG/PNG/WebP, ≤ 5 MB, ≥ 300 px edge **when the dimension is known**; an absent dimension is not guessed |
| Broken policy pattern | never throws; falls back to a literal check |

Full test names: ADV-01 complete creative passes and is normalized; ADV-02 title bounds; ADV-03 no link, phone or HTML in the title; ADV-04 body bounded; ADV-05 destination URL rules; ADV-06 photo placement needs a photo; ADV-07 image facts; ADV-08 unknown facts stay unknown; ADV-09 prohibited claims from the caller; ADV-10 broken pattern never approves silently.

Not done in this step, on purpose: no route, no database column, no UI. The module is not yet called by the campaign engine, because that needs the moderation state and therefore a rehearsed migration.

---

## E-2 — Source preservation check

| Item | Value |
|---|---|
| Branches inspected | 10 Ads branches; 5 already merged into the release line, 5 preserved as reference |
| Evidence | `git merge-base --is-ancestor`, `git rev-list --left-right --count`, `git diff --name-status` |
| Detail | `JASSIM_ADS_SOURCE_PRESERVATION_AND_BUILD_MAP.md` |
| Destructive action | none. No branch reset, no file deleted, no migration rewritten |

---

## Blockers at the end of this entry

| Blocker | Type | Who clears it |
|---|---|---|
| No PostgreSQL: migrations cannot be rehearsed | environment | owner provides an isolated database |
| No browser session | tooling | needs a preview environment |
| No provider keys | access | owner |
| Moderation, reporting and IVT need additive DDL | schema | owner approval after rehearsal |
| Ads policy inputs (D-13..D-17) | decision | owner |
