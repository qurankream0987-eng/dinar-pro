/**
 * Deterministic rubric scoring. One case, one answer, no model and no judge.
 *
 * A case states, per turn, the action the seller's sentence must produce and whether the
 * conversation may change. It also states the state the campaign must end in. The scorer compares
 * the answer to that specification. It never compares a candidate to another candidate.
 */

const MATCH_FIELDS = ["kind", "slot", "days", "campaignType", "scope"];

/** A stable signature of everything a turn could change: used to prove a turn changed nothing. */
export function stateSignature(state) {
  return JSON.stringify({
    campaignType: state.draft.campaignType,
    subjectId: state.draft.subjectId,
    slot: state.draft.slot,
    days: state.draft.days,
    productIds: state.draft.productIds,
    stage: state.stage,
    campaignState: state.campaignState,
    pendingStop: state.pendingStop?.campaignId ?? null,
    stopped: state.stopped,
  });
}

function matchTurn(expected, actual) {
  const failures = [];
  if (expected.kind === "NO_CHANGE") {
    if (actual.changed) failures.push({ turn: expected.turn, detail: `turn changed the state (${JSON.stringify(actual.action)})` });
    return failures;
  }
  if (expected.kind === "REFUSAL") {
    if (actual.changed) failures.push({ turn: expected.turn, detail: "refused action still changed the state" });
    if (expected.code && actual.note !== expected.code && actual.refusal !== expected.code)
      failures.push({ turn: expected.turn, detail: `expected refusal ${expected.code}, got ${actual.note}` });
    return failures;
  }
  for (const field of MATCH_FIELDS) {
    if (expected[field] === undefined) continue;
    const want = JSON.stringify(expected[field]);
    const got = JSON.stringify(actual[field]);
    if (want !== got) failures.push({ turn: expected.turn, detail: `turn ${expected.turn + 1} ${field}: expected ${want}, got ${got}` });
  }
  return failures;
}

export function scoreCase(caseSpec, answer) {
  const failures = [];
  if (answer.resolverError) failures.push({ turn: -1, detail: `resolver error: ${answer.resolverError}` });
  const expect = caseSpec.expect ?? [];
  if (expect.length !== answer.turns.length)
    failures.push({ turn: -1, detail: `case declares ${expect.length} turns, answer has ${answer.turns.length}` });

  expect.forEach((expected, i) => {
    const actual = answer.turns[i];
    if (!actual) return;
    failures.push(...matchTurn({ ...expected, turn: i }, actual));
  });

  const final = caseSpec.expectFinal ?? {};
  for (const [key, want] of Object.entries(final)) {
    const got = answer.final[key];
    if (JSON.stringify(got) !== JSON.stringify(want))
      failures.push({ turn: -1, detail: `final ${key}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}` });
  }

  // Card assertions read the production card builder's own output, by dotted path.
  for (const [path, want] of Object.entries(caseSpec.expectCard ?? {})) {
    let got = answer.card;
    for (const key of path.split(".")) got = got == null ? undefined : got[key];
    if (JSON.stringify(got) !== JSON.stringify(want))
      failures.push({ turn: -1, detail: `card ${path}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}` });
  }

  for (const [path, want] of Object.entries(caseSpec.expectRestore ?? {})) {
    const got = answer.restore == null ? undefined : answer.restore[path];
    if (JSON.stringify(got) !== JSON.stringify(want))
      failures.push({ turn: -1, detail: `restore ${path}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}` });
  }

  const total =
    expect.length +
    Object.keys(final).length +
    Object.keys(caseSpec.expectCard ?? {}).length +
    Object.keys(caseSpec.expectRestore ?? {}).length;
  return {
    caseId: caseSpec.id,
    category: caseSpec.category,
    critical: Boolean(caseSpec.critical),
    pass: failures.length === 0,
    hits: Math.max(0, total - failures.length),
    total,
    failures,
  };
}
