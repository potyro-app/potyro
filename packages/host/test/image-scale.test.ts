import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "@potyro/store";
import { shrinkImage, MAX_EDGE } from "../src/image-scale.js";
import type { MakeCtxBase } from "../src/index.js";

// Photos are cut down where they are kept (ctx.media.put), so a photo an app stores itself after
// `ctx.caps.camera.capture()` is no bigger than one a form's photo field stored. Node has no canvas:
// the browser's two pieces are stood in for, and what is asked of them is what is checked.

interface Drawn { width: number; height: number; type: string }

function browser(photo: { width: number; height: number }, out: (d: Drawn) => Blob | null, decode = true): { drawn: Drawn[] } {
  const drawn: Drawn[] = [];
  vi.stubGlobal("createImageBitmap", async () => {
    if (!decode) throw new Error("cannot decode");
    return { ...photo, close: () => {} };
  });
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(public width: number, public height: number) {}
      getContext() {
        return { drawImage: () => {} };
      }
      async convertToBlob(o: { type: string }) {
        const d = { width: this.width, height: this.height, type: o.type };
        drawn.push(d);
        return out(d);
      }
    },
  );
  return { drawn };
}

const bytes = (n: number, type: string): Blob => new Blob([new Uint8Array(n)], { type });

afterEach(() => vi.unstubAllGlobals());

describe("shrinkImage", () => {
  it("re-encodes a big photo at 2048 on its longest edge, keeping its shape", async () => {
    const { drawn } = browser({ width: 4000, height: 3000 }, (d) => bytes(500, d.type));
    const out = await shrinkImage(bytes(4000, "image/jpeg"));
    expect(drawn).toEqual([{ width: MAX_EDGE, height: 1536, type: "image/jpeg" }]);
    expect(out.size).toBe(500);
    expect(out.type).toBe("image/jpeg");
  });

  it("keeps a PNG a PNG: it may be see-through", async () => {
    const { drawn } = browser({ width: 3000, height: 6000 }, (d) => bytes(500, d.type));
    const out = await shrinkImage(bytes(4000, "image/png"));
    expect(drawn).toEqual([{ width: 1024, height: MAX_EDGE, type: "image/png" }]);
    expect(out.type).toBe("image/png");
  });

  it("leaves a photo that is already small enough exactly as it is", async () => {
    const { drawn } = browser({ width: 2048, height: 1000 }, (d) => bytes(1, d.type));
    const photo = bytes(4000, "image/jpeg");
    expect(await shrinkImage(photo)).toBe(photo);
    expect(drawn).toEqual([]);
  });

  it("never grows a file", async () => {
    browser({ width: 4000, height: 3000 }, (d) => bytes(9000, d.type));
    const photo = bytes(4000, "image/jpeg");
    expect(await shrinkImage(photo)).toBe(photo);
  });

  it("passes through what is not a bitmap photo: a GIF, an SVG, a video, a PDF", async () => {
    const { drawn } = browser({ width: 4000, height: 3000 }, (d) => bytes(1, d.type));
    for (const type of ["image/gif", "image/svg+xml", "image/avif", "video/mp4", "application/pdf", ""]) {
      const file = bytes(4000, type);
      expect(await shrinkImage(file)).toBe(file);
    }
    expect(drawn).toEqual([]);
  });

  it("never fails a capture: a format this browser cannot decode is kept as it came", async () => {
    browser({ width: 4000, height: 3000 }, (d) => bytes(1, d.type), false);
    const photo = bytes(4000, "image/heic");
    expect(await shrinkImage(photo)).toBe(photo);
  });

  it("keeps the original where there is no canvas at all (Node, an old browser)", async () => {
    const photo = bytes(4000, "image/jpeg");
    expect(await shrinkImage(photo)).toBe(photo);
  });
});

describe("ctx.media.put", () => {
  it("stores a photo shrunk, and the original when asked with full: true", async () => {
    const { defineApp } = await import("potyro");
    const { FakeCapabilities } = await import("@potyro/capabilities");
    const { createHost } = await import("../src/index.js");
    browser({ width: 4000, height: 3000 }, (d) => bytes(500, d.type));
    const app = defineApp({
      id: "shrink-fixture",
      name: "Shrink",
      version: "1.0.0",
      schemaVersion: 1,
      entities: { shot: { label: "Shot", displayField: "name", fields: { name: { type: "text" }, photo: { type: "media", accept: "image" } } } },
      pages: [{ id: "all", title: "Shots", view: { type: "list", entity: "shot", display: { primary: "name" } } }],
    });
    const store = new MemoryStore();
    await store.open("shrink-fixture");
    const kept: number[] = [];
    const putBlob = store.putBlob.bind(store);
    store.putBlob = async (b: Blob) => {
      kept.push(b.size);
      return putBlob(b);
    };
    const host = createHost();
    const loaded = await host.load({ kind: "module", app });
    const ui = { toast: () => {}, confirm: async () => true, prompt: async () => null, pick: async () => null };
    const ctx = host.makeCtx(loaded, { store, caps: new FakeCapabilities(), ui, nav: { navigate: () => {} } } as MakeCtxBase);
    await ctx.media.put(bytes(4000, "image/jpeg"));
    await ctx.media.put(bytes(4000, "image/jpeg"), { full: true });
    expect(kept).toEqual([500, 4000]);
  });
});
