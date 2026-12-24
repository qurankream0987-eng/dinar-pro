/**
 * Links in an answer. The address comes from a model or a web page, so it is untrusted: only plain
 * http(s) addresses become links, and the real site name is always shown, whatever the text claims.
 */
export type LinkPart = { text: string } | { href: string; site: string; label?: string };

const STOPS = String.raw`\s<>"'«»“”،؛؟\u200e\u200f\u202a-\u202e\u2066-\u2069`;
const URL_RUN = `https?:\\/\\/[^${STOPS}]+`;
// Inside «[name](address)» the address may hold its own matched brackets, as in …/Dinar_(currency).
const NAMED_URL = `https?:\\/\\/(?:[^${STOPS}()]|\\([^${STOPS}()]*\\))+`;
const LINK = new RegExp(String.raw`\[([^\]\n]{1,300})\]\((${NAMED_URL})\)|${URL_RUN}`, "giu");

function trimmed(url: string): string {
  let end = url.length;
  for (;;) {
    const last = url[end - 1]!;
    const body = url.slice(0, end);
    // A closing bracket belongs to the address only when it was opened there: …/Dinar_(currency)
    if (last === ")" ? body.split(")").length > body.split("(").length : /[.,;:!*_`\]}|]/u.test(last)) end -= 1;
    else return body;
  }
}

function link(raw: string): { href: string; site: string } | undefined {
  try {
    const url = new URL(raw);
    if (!/^https?:$/u.test(url.protocol) || url.username || url.password || !url.hostname.includes(".")) return undefined;
    const site = url.hostname.replace(/^www\./u, "");
    // The end of a long name says whose site it is.
    return { href: url.href, site: site.length > 36 ? `…${site.slice(-35)}` : site };
  } catch {
    return undefined;
  }
}

export function splitLinks(text: string): LinkPart[] {
  if (!/https?:\/\//iu.test(text)) return [{ text }];
  const parts: LinkPart[] = [];
  let last = 0;
  const push = (from: number, to: number) => { if (to > from) parts.push({ text: text.slice(from, to) }); };
  for (const match of text.matchAll(LINK)) {
    const named = match[1] !== undefined;
    const raw = named ? match[2]! : trimmed(match[0]);
    const found = link(raw);
    if (!found) continue;
    const label = named ? match[1]!.replace(/[*_`]+/gu, "").trim() : "";
    push(last, match.index);
    // A name that is itself an address could point elsewhere: the site's own name is enough.
    parts.push(label && !/(?:https?:|www\.|^\S+\.\S+$)/iu.test(label) ? { ...found, label } : found);
    last = match.index + (named ? match[0].length : raw.length);
  }
  push(last, text.length);
  return parts;
}
