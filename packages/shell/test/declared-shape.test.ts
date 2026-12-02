// What an app declared when it ran, kept for the Data page: every field of every app in this repo is
// editable there, whichever way the app wrote it; and the keeping itself.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defineApp, describeApp, type PotyroApp } from "potyro";
import { dataDefinition } from "../src/data-runtime.js";
import { codeMark, mergeShape, rememberShape, rememberedShape, shapeKey, shapeOf } from "../src/declared-shape.js";
import { declaredEntities } from "../src/source-declared.js";

const ROOT = new URL("../../../", import.meta.url);
const APPS: string[] = [
  ...readdirSync(new URL("apps/", ROOT)).flatMap((d) => ["ts", "tsx"].map((ext) => `apps/${d}/${d}.app.${ext}`)),
  ...readdirSync(new URL("examples/", ROOT)).filter((f) => /\.app\.tsx?$/.test(f)).map((f) => `examples/${f}`),
].filter((f) => existsSync(new URL(f, ROOT)));
// An app that imports a library by URL cannot be loaded by Node, which is how this test opens one.
const BY_URL = /\bfrom\s+["']https?:\/\//;
const OPENABLE = APPS.filter((f) => !BY_URL.test(readFileSync(new URL(f, ROOT), "utf8")));

const memory = () => {
  const kept = new Map<string, string>();
  return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
};

const unreadable = (shape: ReturnType<typeof shapeOf>): string[] => {
  const { rejected } = dataDefinition("x", shape);
  return Object.entries(shape).flatMap(([name, e]) => [...e.opaque, ...(rejected[name] ?? [])].map((f) => `${name}.${f}`));
};

describe("every app in this repo, on the Data page", () => {
  it("finds the apps, and can open all but the few that import by URL", () => {
    expect(APPS.length).toBeGreaterThan(20);
    expect(APPS.length - OPENABLE.length).toBeLessThanOrEqual(2);
  });

  it.each(OPENABLE)("%s: every field can be edited there once the app has been opened", async (file) => {
    const app = ((await import(/* @vite-ignore */ new URL(file, ROOT).href)) as { default: PotyroApp }).default;
    // Direct, with its functions, and sealed, where each function is a marker: the same shape.
    const direct = shapeOf(app);
    expect(unreadable(direct)).toEqual([]);
    const sealed = shapeOf(describeApp(app).declared as unknown as PotyroApp);
    expect(sealed).toEqual(direct);
    // Nothing the source's reading had is lost by taking the app's word for it.
    const read = (await declaredEntities(readFileSync(new URL(file, ROOT), "utf8"))) ?? {};
    const merged = mergeShape(read, direct);
    for (const [name, e] of Object.entries(read)) for (const key of Object.keys(e.fields)) expect(merged[name]!.fields[key], `${name}.${key}`).toBeDefined();
    expect(unreadable(merged)).toEqual([]);
  });
});

const app = defineApp({
  id: "cellar",
  name: "Cellar",
  version: "1.0.0",
  schemaVersion: 1,
  entities: {
    bottle: {
      label: "Bottle",
      displayField: "name",
      fields: {
        name: { type: "text", required: true, default: () => "New" },
        colour: { type: "enum", options: [...(["red", "white"] as const)], labels: { red: "Red", white: "White" } },
      },
      computed: { title: { value: (b) => String(b.name) } },
    },
  },
  pages: [],
});
const saved = { id: "u1", source: "export default defineApp({})", lock: undefined };

describe("shapeOf", () => {
  it("keeps the fields as data and leaves out whatever would run", () => {
    expect(shapeOf(app)).toEqual({
      bottle: {
        label: "Bottle",
        displayField: "name",
        opaque: [],
        fields: { name: { type: "text", required: true }, colour: { type: "enum", options: ["red", "white"], labels: { red: "Red", white: "White" } } },
      },
    });
  });

  it("calls a field that is not a field opaque, and survives a definition with no entities", () => {
    expect(shapeOf({ entities: { a: { fields: { odd: "__potyro_fn__", fine: { type: "text" } } } } } as unknown as PotyroApp).a).toEqual({ fields: { fine: { type: "text" } }, opaque: ["odd"] });
    expect(shapeOf({} as PotyroApp)).toEqual({});
  });
});

describe("remembering it", () => {
  it("gives back what was kept for this very code, and nothing for any other", () => {
    const storage = memory();
    rememberShape(saved, app, storage);
    expect([...storage.kept.keys()]).toEqual([shapeKey("u1")]);
    expect(rememberedShape(saved, storage)).toEqual(shapeOf(app));
    expect(rememberedShape({ ...saved, source: `${saved.source} ` }, storage)).toBeNull();
    expect(rememberedShape({ ...saved, lock: { modules: { "a.ts": { file: "f", digest: "d" } } } as never }, storage)).toBeNull();
    expect(rememberedShape({ ...saved, id: "other" }, storage)).toBeNull();
    expect(codeMark(saved)).toBe(codeMark({ ...saved }));
  });

  it("reads what is stored as data only: a function's marker or a broken note gives no power and no failure", () => {
    const storage = memory();
    storage.setItem(shapeKey("u1"), JSON.stringify({ of: codeMark(saved), entities: { bottle: { fields: { name: { type: "text", default: "__potyro_fn__" }, bad: 3 } } } }));
    expect(rememberedShape(saved, storage)).toEqual({ bottle: { fields: { name: { type: "text" } }, opaque: ["bad"] } });
    storage.setItem(shapeKey("u1"), "{not json");
    expect(rememberedShape(saved, storage)).toBeNull();
    expect(rememberedShape(saved, undefined)).toBeNull();
  });

  it("never fails the opening when storage is full", () => {
    const full = { ...memory(), setItem: () => { throw new Error("QuotaExceededError"); } };
    const warned: unknown[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void warned.push(a);
    try {
      expect(() => rememberShape(saved, app, full)).not.toThrow();
    } finally {
      console.warn = warn;
    }
    expect(warned).toHaveLength(1);
  });
});

describe("mergeShape", () => {
  const read = { bottle: { fields: { name: { type: "text" }, gone: { type: "text" } }, opaque: ["colour"], label: "Bottle" }, old: { fields: {}, opaque: [] } };
  it("is the source's reading when the app was never opened here", () => expect(mergeShape(read, null)).toBe(read));
  it("takes the app's word field by field, and keeps what only the source has", () => {
    const merged = mergeShape(read, shapeOf(app));
    expect(Object.keys(merged)).toEqual(["bottle", "old"]);
    expect(merged.bottle!.opaque).toEqual([]);
    expect(merged.bottle!.fields.colour).toMatchObject({ options: ["red", "white"] });
    expect(merged.bottle!.fields.name).toEqual({ type: "text", required: true });
    expect(merged.bottle!.fields.gone).toEqual({ type: "text" });
  });
});
