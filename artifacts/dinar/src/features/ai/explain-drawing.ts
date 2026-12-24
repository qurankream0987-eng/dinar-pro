/**
 * An explanatory drawing (```dinar-drawing {json}```): the model names the parts and how they
 * relate, and this file places them. The model never sends SVG, colours, sizes or links; anything
 * outside this closed shape is dropped. A flow that cannot be drawn clearly becomes plain steps.
 */
export const DRAWING_KINDS = ["STEPS", "CYCLE", "PARTS", "LAYERS", "TREE", "FLOW"] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];
export type DrawingNode = { text: string; note?: string };
export type DrawingLink = { from: number; to: number; label?: string };
export type Drawing = { kind: DrawingKind; title?: string; center?: string; nodes: DrawingNode[]; links: DrawingLink[] };

const MAX_NODES = 10;
const words = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.replace(/\s+/gu, " ").trim().slice(0, max) : undefined);

export function parseDrawing(raw: any): Drawing | undefined {
  const kind = DRAWING_KINDS.find((item) => item === String(raw?.kind ?? "").toUpperCase());
  if (!kind || !Array.isArray(raw.nodes) || raw.nodes.length > MAX_NODES) return undefined;
  const nodes: DrawingNode[] = [];
  for (const item of raw.nodes) {
    const text = words(typeof item === "string" ? item : item?.text, 48);
    // Links point at positions, so one unreadable node refuses the whole drawing.
    if (!text) return undefined;
    const note = words(item?.note, 90);
    nodes.push({ text, ...(note ? { note } : {}) });
  }
  if (nodes.length < 2) return undefined;
  const links: DrawingLink[] = [];
  for (const link of Array.isArray(raw.links) ? raw.links.slice(0, 16) : []) {
    const [from, to, label] = Array.isArray(link) ? link : [link?.from, link?.to, link?.label];
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to || !nodes[from] || !nodes[to]) continue;
    if (links.some((other) => other.from === from && other.to === to)) continue;
    const said = words(label, 16);
    links.push({ from, to, ...(said ? { label: said } : {}) });
  }
  const title = words(raw.title, 80);
  const center = words(raw.center, 32);
  return { kind, ...(title ? { title } : {}), ...(center ? { center } : {}), nodes, links };
}

export type Box = { x: number; y: number; w: number; h: number; lines: string[]; note: string[]; tone: number; number?: number; center?: true };
export type Arrow = { d: string; label?: string; x: number; y: number; plain?: true };
export type Layout = { width: number; top?: number; height: number; boxes: Box[]; arrows: Arrow[]; notesBelow: boolean; asSteps: boolean };

export const WIDTH = 360;
const LINE = 18;
const NOTE_LINE = 15;
const PAD = 11;

/** Breaks text into lines by an estimate of its width; a word longer than a line is cut. */
export function wrap(text: string, width: number, perChar: number, maxLines: number): string[] {
  const room = Math.max(4, Math.floor(width / perChar));
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const piece = word.length > room ? `${word.slice(0, room - 1)}…` : word;
    if (!line) line = piece;
    else if (line.length + 1 + piece.length <= room) line += ` ${piece}`;
    else {
      lines.push(line);
      line = piece;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = `${kept[maxLines - 1]!.slice(0, room - 1)}…`;
  return kept;
}

const box = (node: DrawingNode, x: number, y: number, w: number, tone: number, options: { notes?: boolean; inset?: number; maxLines?: number } = {}): Box => {
  const inner = w - PAD * 2 - (options.inset ?? 0);
  const lines = wrap(node.text, inner, 7.1, options.maxLines ?? 3);
  const note = options.notes && node.note ? wrap(node.note, inner, 6, 3) : [];
  return { x, y, w, h: PAD * 2 + lines.length * LINE + (note.length ? note.length * NOTE_LINE + 3 : 0), lines, note, tone: tone % 5 };
};

function steps(drawing: Drawing): Layout {
  const boxes: Box[] = [];
  const arrows: Arrow[] = [];
  let y = 4;
  drawing.nodes.forEach((node, index) => {
    const at = { ...box(node, 10, y, WIDTH - 20, index, { notes: true, inset: 34 }), number: index + 1 };
    if (index) arrows.push({ d: `M${WIDTH / 2} ${y - 24} V${y - 4}`, x: 0, y: 0 });
    boxes.push(at);
    y += at.h + 26;
  });
  return { width: WIDTH, height: y - 22, boxes, arrows, notesBelow: false, asSteps: drawing.kind !== "STEPS" };
}

function layers(drawing: Drawing): Layout {
  const boxes: Box[] = [];
  let y = 4;
  drawing.nodes.forEach((node, index) => {
    const at = box(node, 10, y, WIDTH - 20, index, { notes: true });
    boxes.push(at);
    y += at.h + 5;
  });
  return { width: WIDTH, height: y - 1, boxes, arrows: [], notesBelow: false, asSteps: false };
}

/** Clockwise from the top. */
function cycle(drawing: Drawing): Layout {
  const count = drawing.nodes.length;
  const width = count > 5 ? 92 : 108;
  const radiusX = (WIDTH - width) / 2 - 6;
  const radiusY = count > 4 ? 138 : 112;
  const middle = { x: WIDTH / 2, y: radiusY + 40 };
  const angle = (index: number) => -Math.PI / 2 + (index * 2 * Math.PI) / count;
  const boxes = drawing.nodes.map((node, index): Box => {
    const made = box(node, 0, 0, width, index, { maxLines: 3 });
    return { ...made, x: middle.x + radiusX * Math.cos(angle(index)) - width / 2, y: middle.y + radiusY * Math.sin(angle(index)) - made.h / 2, number: index + 1 };
  });
  const arrows = boxes.map((from, index) => between(from, boxes[(index + 1) % count]!));
  if (drawing.center) {
    const made = box({ text: drawing.center }, 0, 0, 92, 2, { maxLines: 2 });
    boxes.push({ ...made, x: middle.x - 46, y: middle.y - made.h / 2, center: true });
  }
  return { width: WIDTH, height: middle.y + radiusY + 42, boxes, arrows, notesBelow: true, asSteps: false };
}

/** What a thing is made of: the thing in the middle, its parts on both sides. */
function parts(drawing: Drawing): Layout {
  const side = 122;
  const rows = Math.ceil(drawing.nodes.length / 2);
  const gap = 78;
  const height = rows * gap + 8;
  const name = box({ text: drawing.center ?? drawing.title ?? "" }, 0, 0, 84, 2, { maxLines: 4 });
  const middle: Box = { ...name, x: WIDTH / 2 - 42, y: height / 2 - name.h / 2, center: true };
  const arrows: Arrow[] = [];
  const boxes = drawing.nodes.map((node, index) => {
    const onRight = index % 2 === 0;
    const column = onRight ? rows : drawing.nodes.length - rows;
    const made = box(node, onRight ? WIDTH - side - 2 : 2, 0, side - 4, index);
    const y = height / 2 + ((index - (onRight ? 0 : 1)) / 2 - (column - 1) / 2) * gap;
    const start = onRight ? middle.x + middle.w : middle.x;
    const end = onRight ? made.x : made.x + made.w;
    arrows.push({ d: `M${start} ${height / 2} C${(start + end) / 2} ${height / 2} ${(start + end) / 2} ${y} ${end} ${y}`, x: 0, y: 0, plain: true });
    return { ...made, y: y - made.h / 2 };
  });
  return { width: WIDTH, height, boxes: [...boxes, middle], arrows, notesBelow: true, asSteps: false };
}

/** A straight arrow from one box's edge to the other's. */
function between(from: Box, to: Box, label?: string): Arrow {
  const a = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
  const b = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
  const edge = (at: { x: number; y: number }, of: Box, toward: { x: number; y: number }, gap: number) => {
    const dx = toward.x - at.x;
    const dy = toward.y - at.y;
    const scale = Math.min(dx ? (of.w / 2 + gap) / Math.abs(dx) : Infinity, dy ? (of.h / 2 + gap) / Math.abs(dy) : Infinity, 0.48);
    return { x: Math.round(at.x + dx * scale), y: Math.round(at.y + dy * scale) };
  };
  const start = edge(a, from, b, 2);
  const end = edge(b, to, a, 5);
  return { d: `M${start.x} ${start.y} L${end.x} ${end.y}`, ...(label ? { label } : {}), x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
}

/** Rows from the top; undefined when it loops or a row is too crowded to read. */
function rows(drawing: Drawing): Layout | undefined {
  const { nodes, links } = drawing;
  if (!links.length) return undefined;
  const level = nodes.map(() => 0);
  for (let pass = 0; pass <= nodes.length; pass += 1) {
    let moved = false;
    for (const link of links)
      if (level[link.to]! < level[link.from]! + 1) {
        level[link.to] = level[link.from]! + 1;
        moved = true;
      }
    if (!moved) break;
    if (pass === nodes.length) return undefined;
  }
  // A link that skips a row would cross a box.
  if (links.some((link) => level[link.to]! !== level[link.from]! + 1)) return undefined;
  if (nodes.some((_, index) => !links.some((link) => link.from === index || link.to === index))) return undefined;
  const boxes: Box[] = [];
  let y = 4;
  for (let row = 0; row <= Math.max(...level); row += 1) {
    const inRow = nodes.flatMap((_, index) => (level[index] === row ? [index] : []));
    if (inRow.length > 3) return undefined;
    const parent = (index: number) => {
      const above = links.filter((link) => link.to === index).map((link) => boxes[link.from]!);
      return above.length ? above.reduce((sum, item) => sum + item.x + item.w / 2, 0) / above.length : 0;
    };
    // Right to left, under their parents, so arrows cross as little as possible.
    inRow.sort((a, b) => parent(b) - parent(a) || a - b);
    const w = Math.min(190, (WIDTH - 8 - (inRow.length - 1) * 12) / inRow.length);
    const total = inRow.length * w + (inRow.length - 1) * 12;
    let tallest = 0;
    inRow.forEach((index, position) => {
      const made = box(nodes[index]!, (WIDTH + total) / 2 - w - position * (w + 12), y, w, drawing.kind === "TREE" ? row : index);
      boxes[index] = made;
      tallest = Math.max(tallest, made.h);
    });
    y += tallest + 46;
  }
  const arrows = links.map((link): Arrow => {
    const from = boxes[link.from]!;
    const to = boxes[link.to]!;
    const start = { x: from.x + from.w / 2, y: from.y + from.h + 2 };
    const end = { x: to.x + to.w / 2, y: to.y - 5 };
    const half = (start.y + end.y) / 2;
    return { d: `M${start.x} ${start.y} C${start.x} ${half} ${end.x} ${half} ${end.x} ${end.y}`, ...(link.label ? { label: link.label } : {}), x: start.x * 0.4 + end.x * 0.6, y: half + 4 };
  });
  return { width: WIDTH, height: y - 42, boxes, arrows, notesBelow: true, asSteps: false };
}

/** The picture ends where its boxes end. */
export function layoutDrawing(drawing: Drawing): Layout {
  const layout = placed(drawing);
  const up = Math.min(...layout.boxes.map((item) => item.y)) - 4;
  return { ...layout, top: up, height: Math.max(...layout.boxes.map((item) => item.y + item.h)) + 4 - up };
}

function placed(drawing: Drawing): Layout {
  const count = drawing.nodes.length;
  switch (drawing.kind) {
    case "LAYERS": return layers(drawing);
    case "CYCLE": return count >= 3 && count <= 6 ? cycle(drawing) : steps(drawing);
    case "PARTS": return count <= 8 && (drawing.center || drawing.title) ? parts(drawing) : steps(drawing);
    case "TREE":
    case "FLOW": return rows(drawing) ?? steps(drawing);
    default: return steps(drawing);
  }
}

/** The drawing in words, for a screen reader. */
export function describeDrawing(drawing: Drawing): string {
  const linked = drawing.links.map((link) => `${drawing.nodes[link.from]!.text} ← ${link.label ? `${link.label}: ` : ""}${drawing.nodes[link.to]!.text}`);
  const plain = drawing.nodes.map((node) => node.text);
  const listed = (drawing.kind === "TREE" || drawing.kind === "FLOW") && linked.length ? linked : plain;
  return [drawing.title, drawing.center, listed.join("، ")].filter(Boolean).join(": ");
}
