/**
 * Formulas in an answer: `$3/4$`, `$x^2 + sqrt(9)$`, or the common LaTeX subset (\frac, \sqrt, ^, _…) in
 * $…$, $$…$$, \(…\) and \[…\]. Read into data only; MathText.tsx draws it as MathML. Nothing is executed and
 * what is not understood stays visible as text.
 */
export type MathNode =
  | { kind: "number" | "name" | "operator" | "text"; text: string }
  | { kind: "row"; items: MathNode[]; group?: boolean }
  | { kind: "fraction"; top: MathNode; bottom: MathNode }
  | { kind: "root"; of: MathNode; degree?: MathNode }
  | { kind: "script"; base: MathNode; sub?: MathNode; sup?: MathNode };

const SYMBOLS: Record<string, string> = {
  times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓", leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠", approx: "≈", equiv: "≡",
  to: "→", rightarrow: "→", Rightarrow: "⇒", implies: "⇒", infty: "∞", sum: "∑", prod: "∏", int: "∫", partial: "∂", nabla: "∇",
  in: "∈", degree: "°", circ: "°", angle: "∠", ldots: "…", dots: "…", cdots: "⋯", quad: " ", qquad: " ", percent: "%",
};
const GREEK: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", theta: "θ", lambda: "λ", mu: "μ", pi: "π", rho: "ρ", sigma: "σ",
  tau: "τ", phi: "φ", omega: "ω", Delta: "Δ", Sigma: "Σ", Omega: "Ω", Pi: "Π", Phi: "Φ", Theta: "Θ",
};
/** Names understood without a backslash; short ones that are also ordinary letters or words are left out. */
const PLAIN = new Set(["times", "pm", "infty", "approx", "sum", "alpha", "beta", "theta", "lambda", "pi", "sigma", "omega", "Delta", "sqrt"]);
const TOKEN = /\\[A-Za-z]+|\\.|\d+(?:[.,٫]\d+)*|[٠-٩]+(?:[.,٫][٠-٩]+)*|[A-Za-z]+|[\u0600-\u06FF]+|<=|>=|!=|->|\S/gu;
const ASCII: Record<string, string> = { "*": "×", "-": "−", "<=": "≤", ">=": "≥", "!=": "≠", "->": "→" };
const MAX_CHARS = 400;
const MAX_DEPTH = 16;

export function parseMath(source: string): MathNode {
  const text = source.trim();
  if (text.length > MAX_CHARS) return { kind: "text", text };
  // \text{…} keeps its spaces, so it is lifted out before the text is cut into tokens.
  const kept: string[] = [];
  const tokens = text
    .replace(/\\(?:text|mathrm|textbf|mathbf|operatorname)\s*\{([^{}]*)\}/gu, (_, words: string) => ` \uE000${"\uE001".repeat(kept.push(words) - 1)}\uE002 `)
    .match(/\uE000\uE001*\uE002|[^\uE000]+/gu)?.flatMap((part) => (part.startsWith("\uE000") ? [part] : part.match(TOKEN) ?? [])) ?? [];
  let at = 0;
  const row = (items: MathNode[]): MathNode => (items.length === 1 ? items[0]! : { kind: "row", items });

  function until(close: string | undefined, depth: number): MathNode[] {
    const items: MathNode[] = [];
    while (at < tokens.length && tokens[at] !== close) {
      const node = term(depth);
      if (node) items.push(node);
    }
    if (close && tokens[at] === close) at += 1;
    return items;
  }
  /** The braces of a command, or the one thing after it. */
  const argument = (depth: number): MathNode => atom(depth) ?? { kind: "row", items: [] };
  const bare = (node: MathNode): MathNode => (node.kind === "row" && node.group ? row(node.items.slice(1, -1)) : node);

  function atom(depth: number): MathNode | undefined {
    const token = tokens[at++];
    if (token === undefined) return undefined;
    if (depth > MAX_DEPTH) return { kind: "text", text: token };
    if (token.startsWith("\uE000")) return { kind: "text", text: kept[token.length - 2] ?? "" };
    if (token === "{") return row(until("}", depth + 1));
    if (token === "(" || token === "[") {
      const close = token === "(" ? ")" : "]";
      const inner = until(close, depth + 1);
      return { kind: "row", group: true, items: [{ kind: "operator", text: token }, ...inner, { kind: "operator", text: close }] };
    }
    const command = token.startsWith("\\") && token.length > 1;
    const name = command ? token.slice(1) : token;
    if (command && (name === "left" || name === "right" || name === "displaystyle")) return atom(depth);
    if (command && /^[dt]?frac$/u.test(name)) return { kind: "fraction", top: argument(depth + 1), bottom: argument(depth + 1) };
    if (name === "sqrt") {
      let degree: MathNode | undefined;
      if (tokens[at] === "[") { at += 1; degree = row(until("]", depth + 1)); }
      return { kind: "root", of: bare(argument(depth + 1)), ...(degree ? { degree } : {}) };
    }
    if (command || PLAIN.has(name)) {
      if (SYMBOLS[name]) return { kind: "operator", text: SYMBOLS[name]! };
      if (GREEK[name]) return { kind: "name", text: GREEK[name]! };
      if (/^[,;:! ]$/u.test(name)) return undefined;
      return /^[A-Za-z]/u.test(name) ? { kind: "name", text: name } : { kind: "operator", text: name };
    }
    if (/^[\d٠-٩]/u.test(token)) return { kind: "number", text: token };
    if (/^[A-Za-z]/u.test(token)) return { kind: "name", text: token };
    if (/^[\u0600-\u06FF]/u.test(token)) return { kind: "text", text: token };
    if (token === "}") return undefined;
    return { kind: "operator", text: ASCII[token] ?? token };
  }
  function scripted(depth: number): MathNode | undefined {
    const base = atom(depth);
    if (!base) return undefined;
    let sub: MathNode | undefined;
    let sup: MathNode | undefined;
    while (tokens[at] === "^" || tokens[at] === "_") {
      const up = tokens[at++] === "^";
      // x^-1 keeps its sign with the number.
      const sign = tokens[at] === "-" ? (at += 1, [{ kind: "operator", text: "−" } as MathNode]) : [];
      const value = row([...sign, bare(argument(depth + 1))]);
      if (up) sup = value; else sub = value;
    }
    return sub || sup ? { kind: "script", base, ...(sub ? { sub } : {}), ...(sup ? { sup } : {}) } : base;
  }
  function term(depth: number): MathNode | undefined {
    let node = scripted(depth);
    while (node && node.kind !== "operator" && tokens[at] === "/" && at + 1 < tokens.length) {
      at += 1;
      const bottom = scripted(depth);
      if (!bottom) break;
      node = { kind: "fraction", top: bare(node), bottom: bare(bottom) };
    }
    return node;
  }
  const items: MathNode[] = [];
  while (at < tokens.length) items.push(...until(undefined, 0));
  return row(items);
}

/** `$…$` is also how money is written: it is a formula only when it cannot be a price. */
export function isFormula(inside: string): boolean {
  return inside === inside.trim() && inside.length > 0 && inside.length <= MAX_CHARS
    && /[=^_\\/×÷+<>≤≥≈]|sqrt/u.test(inside) && !/[\u0600-\u06FF]/u.test(inside.replace(/\\text\s*\{[^{}]*\}/gu, ""))
    && !/^[\d.,]+\s*(?:\/|[-–+]\s*$)\s*[A-Za-z]*$/u.test(inside);
}

/** A formula as words, for a reply that is read aloud. */
export function speakableMath(source: string): string {
  const say = (node: MathNode): string => {
    switch (node.kind) {
      case "fraction": return `${say(node.top)} على ${say(node.bottom)}`;
      case "root": return `جذر ${say(node.of)}`;
      case "script": return `${say(node.base)}${node.sub ? ` ${say(node.sub)}` : ""}${node.sup ? (say(node.sup) === "2" ? " تربيع" : ` أس ${say(node.sup)}`) : ""}`;
      case "row": return node.items.map(say).join(" ");
      case "operator": return ({ "=": "يساوي", "+": "زائد", "−": "ناقص", "×": "في", "·": "في", "÷": "على", "≈": "يساوي تقريبًا", "(": "", ")": "", "[": "", "]": "" } as Record<string, string>)[node.text] ?? node.text;
      default: return node.text;
    }
  };
  return say(parseMath(source)).replace(/\s+/gu, " ").trim();
}
