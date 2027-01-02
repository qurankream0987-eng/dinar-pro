/**
 * A store's tool as a flat list of the values a person can give. An API's request body arrives as one
 * object argument («body»), often with objects inside it («body.customer.phone»); every filler works on
 * single values, so the fields are lifted to one level and put back where the store expects them.
 * Pure. The call itself is still validated against the owner-reviewed schema.
 */
export type ShapeSpec = { type?: string; enum?: unknown[]; properties?: Record<string, ShapeSpec>; required?: string[]; items?: ShapeSpec };
export type FlatShape = {
  schema: { type: "object"; properties: Record<string, ShapeSpec>; required: string[] };
  /** The arguments in the store's own nesting. */
  nest: (values: Record<string, unknown>) => Record<string, unknown>;
  /** The same names read back from nested arguments. */
  read: (values: Record<string, unknown>) => Record<string, unknown>;
};

export function flattenSchema(schema: ShapeSpec): FlatShape {
  const leaves: { path: string[]; spec: ShapeSpec; required: boolean; local: boolean }[] = [];
  const walk = (node: ShapeSpec, path: string[], needed: boolean) => {
    for (const [name, spec] of Object.entries(node.properties ?? {})) {
      // A request body is needed even when its document forgot to say so.
      const required = needed && ((node.required ?? []).includes(name) || (path.length === 0 && name === "body"));
      if (spec?.properties && path.length < 5) walk(spec, [...path, name], required);
      else leaves.push({ path: [...path, name], spec: spec ?? {}, required, local: (node.required ?? []).includes(name) });
    }
  };
  walk(schema, [], true);
  const counts = new Map<string, number>();
  for (const leaf of leaves) counts.set(leaf.path.at(-1)!, (counts.get(leaf.path.at(-1)!) ?? 0) + 1);
  // «sender.name» and «recipient.name» keep their owner; a name used once stays as it is.
  const named = leaves.map((leaf) => ({ ...leaf, name: counts.get(leaf.path.at(-1)!)! > 1 ? leaf.path.filter((part) => part !== "body").join("_") : leaf.path.at(-1)! }));
  return {
    schema: { type: "object", properties: Object.fromEntries(named.map((leaf) => [leaf.name, leaf.spec])), required: named.filter((leaf) => leaf.required).map((leaf) => leaf.name) },
    nest: (values) => {
      const out: Record<string, unknown> = {};
      for (const leaf of named) {
        if (values[leaf.name] === undefined) continue;
        // An optional object is sent only when every value it needs is there.
        const parent = leaf.path.slice(0, -1);
        if (parent.length && !leaf.required && named.some((other) => other.local && other.path.slice(0, -1).join(".") === parent.join(".") && values[other.name] === undefined)) continue;
        let node = out;
        for (const part of parent) node = (node[part] ??= {}) as Record<string, unknown>;
        node[leaf.path.at(-1)!] = values[leaf.name];
      }
      return out;
    },
    read: (values) => Object.fromEntries(named.flatMap((leaf) => {
      const value = leaf.path.reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), values);
      return value === undefined ? [] : [[leaf.name, value]];
    })),
  };
}
