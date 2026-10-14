/**
 * Reading LinkedIn's normalized JSON tolerantly: `included[]` entities
 * referenced by `*field` urns, AttributedText `{ text }`, collections under
 * `data.data.<query>` or `data.<query>`. A missing field is an empty value;
 * nothing here throws on a reply it does not understand.
 */

export type Rec = Record<string, unknown>;

export function isRecord(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function recordAt(value: unknown, key: string): Rec | null {
  const found = isRecord(value) ? value[key] : undefined;
  return isRecord(found) ? found : null;
}

export function records(value: unknown): Rec[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** An AttributedText `{ text }`, or a plain string. */
export function textOf(value: unknown): string {
  return typeof value === "string" ? value : str(isRecord(value) ? value["text"] : undefined);
}

export function typeIs(entity: Rec, suffix: string): boolean {
  return str(entity["$type"]).endsWith(suffix);
}

export function includedOf(body: unknown): Rec[] {
  return isRecord(body) ? records(body["included"]) : [];
}

export function lookupOf(included: Rec[]): Map<string, Rec> {
  const lookup = new Map<string, Rec>();
  for (const entity of included) {
    const urn = str(entity["entityUrn"]);
    if (urn !== "") lookup.set(urn, entity);
  }
  return lookup;
}

/** The query's collection: `data.data.<query>` (live) or `data.<query>` (older), the first with elements. */
export function collectionOf(body: unknown): Rec | null {
  const data = recordAt(body, "data");
  if (data === null) return null;
  const inner = recordAt(data, "data") ?? data;
  if ("elements" in inner || "*elements" in inner) return inner;
  for (const value of Object.values(inner)) {
    if (isRecord(value) && ("elements" in value || "*elements" in value)) return value;
  }
  return null;
}

export function resolve(refs: unknown, lookup: Map<string, Rec>): Rec[] {
  if (!Array.isArray(refs)) return [];
  const found: Rec[] = [];
  for (const ref of refs) {
    const entity = typeof ref === "string" ? lookup.get(ref) : undefined;
    if (entity !== undefined) found.push(entity);
  }
  return found;
}

/** The collection's entities: by reference, inline, or failing both every included entity of that type. */
export function elementsOf(body: unknown, typeSuffix: string): Rec[] {
  const included = includedOf(body);
  const collection = collectionOf(body);
  const referenced = resolve(collection?.["*elements"], lookupOf(included));
  if (referenced.length > 0) return referenced;
  const inline = records(collection?.["elements"]);
  if (inline.length > 0) return inline;
  return included.filter((entity) => typeIs(entity, typeSuffix));
}

export function vanityOf(url: string): string {
  const match = /\/in\/([^/?#]+)/.exec(url);
  const raw = match?.[1] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** The JSON of a text, or null. */
export function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
