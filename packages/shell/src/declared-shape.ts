// The shape an app declared when it last ran here, kept for the Data page.
//
// The Data page shows and edits any app's records without running the app (data-runtime.ts). Read
// from the source alone, a field keeps only what is written there as a literal: `options: [...KINDS]`
// has no options, `labels: KIND_WORDS` no labels, `kind: choice("a")` is no field at all. Apps are
// written that way for good reasons (one list used twice, a table of words per language), and their
// fields then fell out of the edit form, or showed keys where the app shows words.
//
// Opening an app already yields its validated definition, direct or sealed. With every function
// taken out, its entities and fields are plain data, and that is what is kept here, beside the app
// on this device. The Data page reads it in place of the source when it was made from the very code
// the app has now; an app that has never been opened here is read from its source, as before.
// Nothing of the app runs to show its data, which is the point of the Data page's design.

import { FN_MARKER, type AppDefinition } from "potyro";
import type { DeclaredEntity } from "./source-declared.js";
import type { JsonLiteral } from "./source-ast.js";
import type { UserApp } from "./user-apps.js";

/** Where an app's shape is kept; `erase-app-data.ts` removes it with the app. */
export const shapeKey = (appId: string): string => `potyro:data-shape:user:${appId}`;

type Shape = Record<string, DeclaredEntity>;
type Kept = { of: string; entities: Shape };
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

/** A value with nothing that runs in it; undefined when it is, or holds, a function. */
function plain(value: unknown, depth = 0): JsonLiteral | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value === FN_MARKER ? undefined : value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "object" || depth > 8) return undefined;
  if (Array.isArray(value)) {
    const items = value.map((v) => plain(v, depth + 1));
    return items.every((v) => v !== undefined) ? (items as JsonLiteral[]) : undefined;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) return undefined;
  const out: Record<string, JsonLiteral> = {};
  for (const [k, v] of Object.entries(value)) {
    const p = plain(v, depth + 1);
    if (p !== undefined) out[k] = p;
  }
  return out;
}

const words = (v: unknown): string | Record<string, string> | undefined => {
  if (typeof v === "string") return v === FN_MARKER ? undefined : v;
  const p = plain(v);
  return p && typeof p === "object" && !Array.isArray(p) && Object.values(p).every((w) => typeof w === "string") ? (p as Record<string, string>) : undefined;
};

/** The entities and fields of a loaded definition, as data: what `declaredEntities` reads from a source. */
export function shapeOf(definition: Pick<AppDefinition, "entities">): Shape {
  const out: Shape = {};
  for (const [name, entity] of Object.entries(definition.entities ?? {})) {
    const fields: DeclaredEntity["fields"] = {};
    const opaque: string[] = [];
    for (const [key, field] of Object.entries((entity as { fields?: Record<string, unknown> }).fields ?? {})) {
      const read = plain(field);
      if (read && typeof read === "object" && !Array.isArray(read) && typeof read.type === "string") fields[key] = read;
      else opaque.push(key);
    }
    const e = entity as { label?: unknown; displayField?: unknown; editableBy?: unknown };
    const label = words(e.label);
    out[name] = {
      fields,
      opaque,
      ...(label ? { label } : {}),
      ...(typeof e.displayField === "string" && e.displayField !== FN_MARKER ? { displayField: e.displayField } : {}),
      ...(typeof e.editableBy === "string" && e.editableBy !== FN_MARKER ? { editableBy: e.editableBy } : {}),
    };
  }
  return out;
}

/** Which code a shape was read from: the source and every module and library it is made of. */
export function codeMark(app: Pick<UserApp, "source" | "lock">): string {
  const text = `${app.source}\u0000${JSON.stringify(app.lock ?? null)}`;
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b) + (b << 5);
  }
  return `${text.length}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

/** Keep what this app declared, now that it has been opened. Never fails the opening. */
export function rememberShape(app: Pick<UserApp, "id" | "source" | "lock">, definition: Pick<AppDefinition, "entities">, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(shapeKey(app.id), JSON.stringify({ of: codeMark(app), entities: shapeOf(definition) } satisfies Kept));
  } catch (e) {
    // Full storage, or none: the Data page reads the source, as it did before this existed.
    console.warn("[potyro] the app's shape could not be kept for the Data page", e);
  }
}

/** What this app declared when it was last opened, if that was with the code it has now. */
export function rememberedShape(app: Pick<UserApp, "id" | "source" | "lock">, storage: Storage | undefined = globalThis.localStorage): Shape | null {
  try {
    const raw = storage?.getItem(shapeKey(app.id));
    if (!raw) return null;
    const kept = JSON.parse(raw) as Partial<Kept> | null;
    if (!kept || kept.of !== codeMark(app) || !kept.entities || typeof kept.entities !== "object") return null;
    // Read back through the same sieve: what is stored is data, and is trusted no further than that.
    return shapeOf({ entities: kept.entities as unknown as AppDefinition["entities"] });
  } catch {
    return null;
  }
}

/**
 * The shape the Data page shows: what the app declared when it ran, entity by entity and field by
 * field, and the source's reading for whatever that does not have.
 */
export function mergeShape(fromSource: Shape, remembered: Shape | null): Shape {
  if (!remembered) return fromSource;
  const out: Shape = {};
  for (const name of new Set([...Object.keys(remembered), ...Object.keys(fromSource)])) {
    const ran = remembered[name];
    const read = fromSource[name];
    if (!ran || !read) {
      out[name] = (ran ?? read)!;
      continue;
    }
    const fields = { ...read.fields, ...ran.fields };
    out[name] = { ...read, ...ran, fields, opaque: [...new Set([...read.opaque, ...ran.opaque])].filter((k) => !(k in fields)) };
  }
  return out;
}
