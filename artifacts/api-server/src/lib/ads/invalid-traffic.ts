/**
 * Jassim Ads — invalid-click protection (AD-08).
 *
 * Pure and deterministic: it looks at the facts of one click and the threshold policy the owner
 * sets. There is NO default policy: with no policy the module flags nothing, because a threshold
 * is an owner decision (D-17) and this module does not invent one.
 *
 * A click is flagged, never silently deleted: the reporting layer counts valid and invalid clicks
 * apart, so the advertiser sees both numbers. No automatic charge, credit or refund is made here.
 */

export type AdClickFacts = {
  clickId: string;
  campaignId: string;
  /** Opaque identifiers the server already recorded. Empty means "unknown", not "suspicious". */
  visitorId?: string | null;
  ipHash?: string | null;
  userAgentHash?: string | null;
  at: Date;
  /** When the impression that led to this click happened, if the server has it. */
  impressionAt?: Date | null;
};

export type IvtPolicy = {
  /** More clicks from one visitor in the window than this is flagged. */
  maxClicksPerVisitor?: number;
  /** More clicks from one address hash in the window than this is flagged. */
  maxClicksPerIp?: number;
  /** A click sooner than this after its impression is flagged. */
  minSecondsFromImpression?: number;
  /** Higher than this from one user-agent hash in the window is flagged. */
  maxClicksPerUserAgent?: number;
  windowSeconds: number;
};

export type IvtFlag =
  | "CLICK_TOO_SOON"
  | "VISITOR_FLOOD"
  | "IP_FLOOD"
  | "USER_AGENT_FLOOD"
  | "CLICK_BEFORE_IMPRESSION";

export type IvtVerdict = {
  /** Declared invalid by a rule above. Unknown facts alone never make a click invalid. */
  invalid: boolean;
  flags: IvtFlag[];
};

export function evaluateAdClick(click: AdClickFacts, history: readonly AdClickFacts[], policy: IvtPolicy): IvtVerdict {
  const flags: IvtFlag[] = [];
  const windowMs = Math.max(0, policy.windowSeconds) * 1000;
  // Scope: one campaign, and only clicks that already happened. A click in another campaign is
  // not evidence, and a later click is not evidence either.
  const inWindow = (other: AdClickFacts) =>
    other.campaignId === click.campaignId &&
    other.clickId !== click.clickId &&
    other.at.getTime() <= click.at.getTime() &&
    click.at.getTime() - other.at.getTime() <= windowMs;

  if (click.impressionAt) {
    const gap = click.at.getTime() - click.impressionAt.getTime();
    if (gap < 0) flags.push("CLICK_BEFORE_IMPRESSION");
    else if (policy.minSecondsFromImpression !== undefined && gap < policy.minSecondsFromImpression * 1000)
      flags.push("CLICK_TOO_SOON");
  }

  const count = (key: keyof AdClickFacts, value: string | null | undefined) =>
    value && click[key] === value ? history.filter((other) => inWindow(other) && other[key] === value).length : -1;

  const visitor = count("visitorId", click.visitorId);
  if (policy.maxClicksPerVisitor !== undefined && visitor >= policy.maxClicksPerVisitor) flags.push("VISITOR_FLOOD");
  const ip = count("ipHash", click.ipHash);
  if (policy.maxClicksPerIp !== undefined && ip >= policy.maxClicksPerIp) flags.push("IP_FLOOD");
  const agent = count("userAgentHash", click.userAgentHash);
  if (policy.maxClicksPerUserAgent !== undefined && agent >= policy.maxClicksPerUserAgent) flags.push("USER_AGENT_FLOOD");

  return { invalid: flags.length > 0, flags };
}

/**
 * Splits recorded clicks into the two honest totals.
 *
 * The input order does not change the result: the rows are read in time order first, so a stored
 * export in any order gives the same verdict for the same click. Only earlier clicks of the same
 * campaign are evidence.
 */
export function classifyAdClicks(
  clicks: readonly AdClickFacts[],
  policy: IvtPolicy,
): { valid: AdClickFacts[]; invalid: Array<{ click: AdClickFacts; verdict: IvtVerdict }> } {
  const ordered = [...clicks].sort(
    (a, b) => a.at.getTime() - b.at.getTime() || a.clickId.localeCompare(b.clickId),
  );
  const valid: AdClickFacts[] = [];
  const invalid: Array<{ click: AdClickFacts; verdict: IvtVerdict }> = [];
  const seen: AdClickFacts[] = [];
  for (const click of ordered) {
    const verdict = evaluateAdClick(click, seen, policy);
    if (verdict.invalid) invalid.push({ click, verdict });
    else valid.push(click);
    seen.push(click);
  }
  return { valid, invalid };
}
