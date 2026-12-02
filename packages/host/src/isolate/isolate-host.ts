// IsolateHost (docs/05, docs/07): the untrusted runner. The app bundle runs in a QuickJS-WASM
// isolate with NO ambient authority — no fetch, DOM, filesystem, or globals. The single bridge
// out is `ctx`, mediated by the host. Records/params marshal in, values marshal out, under
// memory + time limits. The memory limit is the size its engine's WebAssembly memory may reach, and
// no more (bounded-memory.ts): a box that asks for more is stopped, and what it held is let go.

import type { AppDefinition, Ctx, KeepWhileHidden, PotyroRecord, PermissionManifest, Resolved, UiProgress, UiTimer, Value, Words } from "potyro";
import type { TimerData } from "../timers.js";
import { AppCodeError, HostFault, thrownFrom, thrownOf } from "../app-error.js";
import { catalogFor, localize } from "potyro";
import { hostPure, PURE_ERROR } from "../format.js";
import type { Store } from "@potyro/store";
import type { BindingRef, LoadedApp, Provenance } from "../types.js";
import { prefetchRelated, resolveRecord, type ResolveDeps } from "../resolve.js";
import { applyTextEdits, assertCollaborativeText, assertCountable, assertPatchFits, assertValuesFit, checkTextBase, checkTextEdits, currentPeople, everyone } from "../values-gate.js";
import { afterEarlierEdits } from "../text-queue.js";
import { mapEditsOnto } from "../text-transform.js";
import { guestBookOf } from "../guests.js";
import { assertNotAuthor, stampAuthor, stripAuthor } from "../authorship.js";
import { deserialize, serialize } from "./marshal.js";
import { BOX_BYTES, HARNESS_SOURCE, PICTURE_BYTES } from "./harness.js";
import { boxMemory, type BoxMemory } from "./bounded-memory.js";
import { AI_LIMITS } from "../ai.js";
import { SocketBridge, type BoxSocketEvent, type BoxSocketInfo } from "../socket-bridge.js";
import { SpeechBridge, type BoxSpeechEvent, type BoxSpeechInfo } from "../speech-bridge.js";

const KV_PREFIX = "kv:";

// Minimal structural types for the QuickJS async context we depend on (avoids a hard type dep).
export interface QuickJSHandle {
  dispose(): void;
}
export interface QuickJSAsyncContextLike {
  global: QuickJSHandle;
  undefined: QuickJSHandle;
  newString(s: string): QuickJSHandle;
  getString(h: QuickJSHandle): string;
  setProp(target: QuickJSHandle, key: string, value: QuickJSHandle): void;
  newFunction(name: string, fn: (...args: QuickJSHandle[]) => QuickJSHandle | undefined): QuickJSHandle;
  /** Buffers across the edge as they are (a picture's bytes). Optional: without them bytes cross as base64. */
  newArrayBuffer?(buffer: ArrayBufferLike): QuickJSHandle;
  getArrayBuffer?(h: QuickJSHandle): { value: Uint8Array; dispose(): void };
  /** A handle's `typeof`, without running anything of the box's: asked before a value is read. */
  typeof?(h: QuickJSHandle): string;
  newAsyncifiedFunction(name: string, fn: (...args: QuickJSHandle[]) => Promise<QuickJSHandle>): QuickJSHandle;
  evalCode(code: string): { error?: QuickJSHandle; value?: QuickJSHandle };
  evalCodeAsync(code: string): Promise<{ error?: QuickJSHandle; value?: QuickJSHandle }>;
  unwrapResult(result: { error?: QuickJSHandle; value?: QuickJSHandle }): QuickJSHandle;
  resolvePromise(h: QuickJSHandle): Promise<{ error?: QuickJSHandle; value?: QuickJSHandle }>;
  runtime: {
    executePendingJobs(): unknown;
    setMemoryLimit(bytes: number): void;
    setInterruptHandler(cb: () => boolean): void;
    removeInterruptHandler?(): void;
  };
  dispose(): void;
}

export interface IsolateLoaderOptions {
  store: Store;
  /**
   * Factory for a fresh async context, in an engine of its own built on `memory` (`boundedContexts`,
   * bounded-memory.ts). A context built on any other memory is refused: nothing would bound it.
   */
  newContext: (memory: WebAssembly.Memory) => Promise<QuickJSAsyncContextLike>;
  /**
   * The most memory one app's box may hold, all of it together — its objects, strings and buffers,
   * and the engine's own. It is the maximum of the WebAssembly memory the engine lives in, so the
   * engine cannot pass it; a box that asks for more is stopped (`HostFault`, "stopped").
   */
  memoryLimitBytes?: number;
  /** Budget for each `invoke()` — one computed/action/filter/etc. call. See `loadTimeoutMs` for the load budget, which is a separate, larger number. */
  timeoutMs?: number;
  /**
   * Budget for `loadIsolated` itself — running the bundle's top-level module body, stringifying
   * the definition, and evaluating the harness. This is deliberately independent of `timeoutMs`:
   * a load does strictly more work than a single call (a large bundle, on a slow device, or a
   * deadline crossed while the tab is backgrounded can legitimately take longer than one call is
   * allowed), so reusing the call budget for it made ordinary loads fail, not just runaway ones.
   * Defaults generous so callers that pass no override (real user paths — opening a shared app,
   * Studio validation) do not regress.
   */
  loadTimeoutMs?: number;
}

/**
 * The most one shared app's box holds: 96 MB. Three of the largest pictures a box handles
 * (`PICTURE_BYTES`, 25 MB) — one read from a capture, an edited copy of it, and the copy the engine
 * makes while that one is handed back out — measured at 80 MB of the engine's memory, and the rest
 * for the engine itself (about 5 MB) and the app's own objects. The engine asks for memory a little
 * ahead of its need, so the last 5% may be refused to a small request.
 */
export const DEFAULT_MEMORY = 96 * 1024 * 1024;
const DEFAULT_TIMEOUT = 1000; // ms per invoke() call — NOT the load; see DEFAULT_LOAD_TIMEOUT
const DEFAULT_LOAD_TIMEOUT = 5000; // ms for loadIsolated (parse + eval bundle + harness install)

function base64OfBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** `ui.share`'s options as the isolate sends them: bytes come as base64 (there is no Blob in QuickJS). */
function shareFromIsolate(opts: unknown): never {
  if (!opts || typeof opts !== "object" || !Array.isArray((opts as { files?: unknown }).files)) return opts as never;
  const files = ((opts as { files: unknown[] }).files).map((f) =>
    f && typeof f === "object" && typeof (f as { __bytes?: unknown }).__bytes === "string" ? bytesOfBase64((f as { __bytes: string }).__bytes) : f,
  );
  return { ...(opts as object), files } as never;
}

/** How many captures are held for a box at once; the oldest is let go. */
const SHOTS_HELD = 8;
/**
 * The most bytes the host keeps for one box in each of two places: its captures, and the buffers on
 * their way across its edge. Two pictures' worth — one going out while one comes in (read a capture,
 * hand back the edited bytes), or two full-size photos held — and no more: without a total, a box
 * could make the host keep a fresh 25 MB copy per call to `__hostBytesOut`, eight times over.
 */
const HELD_BYTES = 2 * PICTURE_BYTES;
/** How many buffers may be on their way at once, however small. */
const CROSSING_HELD = 32;

const NOT_BYTES = "!these are not bytes";
const NOT_ARRIVED = "those bytes did not arrive: hand them over again";

const megabytes = (n: number): string => `${Math.round(n / 104857.6) / 10} MB`;

function bytesOfBase64(b64: string): Uint8Array {
  // Longer than the box may send is not something its own encoder made: refused before it is decoded.
  if (b64.length > Math.ceil(BOX_BYTES / 3) * 4) throw new Error(`these bytes are more than a shared app passes at once (${megabytes(BOX_BYTES)})`);
  let binary: string;
  try {
    binary = atob(b64);
  } catch {
    throw new Error("these bytes did not arrive whole: they are not base64");
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

class IsolateLoadedApp implements LoadedApp {
  readonly definition: AppDefinition;
  readonly provenance: Provenance = "untrusted";
  readonly permissions: PermissionManifest;

  private ctxHost: Ctx | null = null;
  /** Captures taken by this box, kept here so their bytes never have to cross into it (see harness `Picture`). */
  private readonly shots = new Map<string, Blob>();
  private shotSeq = 0;
  /**
   * Bytes between the box and the host, by number: handed out by the box, or waiting for it to take.
   * Each is taken once, within the tick it was made in; whatever is left when the box's last running
   * call ends is dropped (`invoke`), and all of them together stay within `HELD_BYTES`.
   */
  private readonly crossing = new Map<string, Uint8Array>();
  private crossingBytes = 0;
  /** Calls into the box that have not ended yet. */
  private running = 0;
  private progress = new Map<string, UiProgress>();
  /** Screens the box holds on and timers it draws, by its id for each (`ui.keepAwake`, `ui.drawsTimer`). */
  private awake = new Map<string, { release(): void }>();
  private disposed = false;
  /** Why this box was stopped for good: it asked for more memory than it may hold. */
  private spent: HostFault | null = null;
  /** Calls waiting on the box, to be told when it is stopped under them. */
  private readonly waiting = new Set<(why: HostFault) => void>();
  /** Questions open for the person, and the time they have held calls up — a call's budget pauses for them. */
  private questionsOpen = 0;
  private questionSince = 0;
  private questionMs = 0;
  private readonly resolveDeps: ResolveDeps;
  /**
   * Live connections (docs/28): the host holds them; the box has a number for each, and its events go
   * in through `__potyro.sock` — bytes as base64, as everything over this bridge. A message held in the
   * box (no `onMessage` yet) is acked when the app takes it, so the bridge's window bounds the box.
   */
  private readonly sockets = new SocketBridge((ev) => this.socketIn(ev));
  /** Listenings (docs/29): the host holds the microphone; what it hears goes in through `__potyro.speech`. */
  private readonly speech = new SpeechBridge(
    (ev) => this.speechIn(ev),
    (lid) => {
      if (this.listening.delete(lid)) this.closeQuestion();
    },
  );
  /** Listenings that are on: the person speaking, which — like a question — pauses a call's budget. */
  private readonly listening = new Set<number>();

  constructor(
    private vm: QuickJSAsyncContextLike,
    definition: AppDefinition,
    private readonly store: Store,
    private readonly timeoutMs: number,
    private memory: BoxMemory | null = null,
  ) {
    this.definition = definition;
    this.permissions = definition.permissions ?? {};
    this.resolveDeps = {
      definition,
      store,
      // computed are evaluated inside the VM, never here (would re-enter the isolate). The
      // host-side resolver is only used with computed=false, so memo/computing stay empty.
      callComputed: async () => {
        throw new Error("isolate: host must not evaluate computed");
      },
      ctx: undefined as unknown as Ctx,
      memo: new Map(),
      computing: new Set(),
    };
  }

  // ---- host-side bridge servicing ctx.* ops from inside the VM ----
  private async handleOp(op: Record<string, unknown>): Promise<string> {
    const kind = op.op as string;
    const nul = serialize(null);

    switch (kind) {
      case "log":
        // eslint-disable-next-line no-console
        console.log(`[${this.definition.id}]`, ...((op.args as unknown[]) ?? []));
        return nul;
      case "data.all": {
        const rows = await this.store.all(op.entity as string);
        // A cache for this one call: these deps live as long as the isolate, and a cache that did
        // too would serve rows from before any later write.
        const deps = { ...this.resolveDeps, records: new Map() };
        await prefetchRelated(deps, op.entity as string, rows);
        const resolved = await Promise.all(rows.map((r) => resolveRecord(deps, op.entity as string, r, false)));
        return serialize(resolved);
      }
      case "data.get": {
        const raw = await this.store.get(op.entity as string, op.id as string);
        return serialize(raw ? await resolveRecord(this.resolveDeps, op.entity as string, raw, false) : null);
      }
      // The same authorship rule as the direct ctx (authorship.ts): an untrusted app is exactly the
      // code that must not be able to forge or rewrite `createdBy`.
      case "data.create": {
        const me = this.ctxHost?.me.id;
        if (!me) throw new Error("ctx.create: no identity to stamp the record with");
        const clean = stampAuthor(op.data, me);
        assertValuesFit(this.shown(), op.entity as string, clean, currentPeople(this.ctxHost?.space, this.ctxHost?.me, guestBookOf(this.ctxHost)));
        const row = await this.store.insert(op.entity as string, clean as Partial<PotyroRecord>);
        return serialize(await resolveRecord(this.resolveDeps, op.entity as string, row, false));
      }
      case "data.patch": {
        const clean = stripAuthor(op.data);
        const current = (await this.store.get(op.entity as string, op.id as string)) as Record<string, unknown> | null;
        assertPatchFits(this.shown(), op.entity as string, clean, current, {
          now: currentPeople(this.ctxHost?.space, this.ctxHost?.me, guestBookOf(this.ctxHost)),
          ever: everyone(this.store, guestBookOf(this.ctxHost)),
        });
        const row = await this.store.update(op.entity as string, op.id as string, clean as Partial<PotyroRecord>);
        return serialize(await resolveRecord(this.resolveDeps, op.entity as string, row, false));
      }
      // A shared app runs HERE, so this is the surface that decides whether counting is safe for the
      // people it was shared with. Same fallback as the direct path: a store that cannot add deltas
      // is single-writer, where read-modify-write has nothing to race with.
      case "data.increment": {
        const entity = op.entity as string;
        const id = op.id as string;
        const field = op.field as string;
        assertNotAuthor(field);
        assertCountable(this.shown(), entity, field);
        const delta = Number(op.delta);
        if (!Number.isFinite(delta)) throw new Error("ctx.increment: delta must be a number");
        if (this.store.increment) {
          await this.store.increment(entity, id, field, delta);
        } else {
          const current = await this.store.get(entity, id);
          const base = Number((current as Record<string, unknown> | null)?.[field] ?? 0);
          await this.store.update(entity, id, { [field]: base + delta } as Partial<PotyroRecord>);
        }
        const row = await this.store.get(entity, id);
        if (!row) throw new Error(`increment: ${entity}/${id} not found`);
        return serialize(await resolveRecord(this.resolveDeps, entity, row, false));
      }
      case "data.access":
        return serialize(this.store.recordAccess ? await this.store.recordAccess(op.entity as string, op.id as string) : "admin");
      case "text.edit":
      case "text.runs":
      case "text.anchor":
      case "text.index": {
        // The same surface as the direct ctx's `text` (make-ctx.ts), for an app that runs here.
        const entity = op.entity as string;
        const id = op.id as string;
        const field = op.field as string;
        assertCollaborativeText(this.shown(), entity, field);
        const current = async (): Promise<string> => {
          const row = await this.store.get(entity, id);
          if (!row) throw new Error(`ctx.text: ${entity}/${id} not found`);
          const v = (row as Record<string, unknown>)[field];
          return typeof v === "string" ? v : "";
        };
        if (op.op === "text.edit") {
          const edits = checkTextEdits(op.edits);
          const base = checkTextBase(op.opts);
          await afterEarlierEdits(this.store, entity, id, field, async () => {
            const now = await current();
            const mapped = base === undefined ? edits : mapEditsOnto(base, now, edits);
            if (!mapped.length) return;
            if (this.store.editText) await this.store.editText(entity, id, field, mapped);
            else await this.store.update(entity, id, { [field]: applyTextEdits(now, mapped) } as Partial<PotyroRecord>);
          });
          const row = await this.store.get(entity, id);
          if (!row) throw new Error(`ctx.text: ${entity}/${id} not found`);
          return serialize(await resolveRecord(this.resolveDeps, entity, row, false));
        }
        if (op.op === "text.runs") {
          if (this.store.textRuns) return serialize(await this.store.textRuns(entity, id, field));
          const text = await current();
          return serialize(text ? [{ text, by: this.ctxHost?.me.id ?? null }] : []);
        }
        if (op.op === "text.anchor") {
          const n = Math.max(0, Math.floor(Number(op.at)) || 0);
          if (this.store.textAnchor) return serialize(await this.store.textAnchor(entity, id, field, n));
          const text = await current();
          return serialize(n >= text.length ? "end" : `i:${n}`);
        }
        const anchor = String(op.anchor);
        if (this.store.textIndex) return serialize(await this.store.textIndex(entity, id, field, anchor));
        const text = await current();
        if (anchor === "end") return serialize(text.length);
        const n = anchor.startsWith("i:") ? Number(anchor.slice(2)) : NaN;
        return serialize(Number.isInteger(n) && n >= 0 ? Math.min(n, text.length) : null);
      }
      case "data.delete":
        await this.store.delete(op.entity as string, op.id as string);
        return nul;
      case "storage.get": {
        const raw = await this.store.kvGet(KV_PREFIX + (op.key as string));
        return serialize(raw == null ? null : JSON.parse(raw));
      }
      case "storage.set":
        await this.store.kvSet(KV_PREFIX + (op.key as string), JSON.stringify(op.value));
        return nul;
      case "storage.delete":
        await this.store.kvDelete(KV_PREFIX + (op.key as string));
        return nul;
      case "storage.keys": {
        const all = (await this.store.kvKeys?.(KV_PREFIX)) ?? [];
        const prefix = (op.prefix as string | null) ?? null;
        return serialize(all.map((k) => k.slice(KV_PREFIX.length)).filter((k) => (prefix ? k.startsWith(prefix) : true)));
      }
      case "ui.toast":
        this.ctxHost?.ui.toast(op.msg as Words);
        return nul;
      // Questions for the person (#112) — and the older confirm/prompt/pick. Plain data both ways, no
      // permission: none of them reach outside the app. While one is open the call's budget pauses.
      case "ui.confirm":
      case "ui.prompt":
      case "ui.pick":
      case "ui.sheet":
      case "ui.menu":
      case "ui.form":
      case "ui.share": {
        const ctx = this.ctxHost;
        if (!ctx) return nul;
        this.openQuestion();
        try {
          const opts = (op.opts ?? undefined) as never;
          const answer =
            kind === "ui.confirm"
              ? await ctx.ui.confirm(op.msg as Words, opts)
              : kind === "ui.prompt"
                ? await ctx.ui.prompt(op.msg as Words, opts)
                : kind === "ui.pick"
                  ? // `opts.label` is a function and cannot cross, so only `{multi}` arrives: an untrusted
                    // picker labels items the host's default way — a deliberate gap, not an oversight.
                    await ctx.ui.pick(op.items as unknown[], opts)
                  : kind === "ui.sheet"
                    ? await ctx.ui.sheet(opts)
                    : kind === "ui.menu"
                      ? await ctx.ui.menu(opts)
                      : kind === "ui.share"
                        ? await ctx.ui.share(shareFromIsolate(opts))
                        : await ctx.ui.form(opts);
          return serialize((answer ?? (kind === "ui.confirm" || kind === "ui.share" ? false : null)) as Value);
        } finally {
          this.closeQuestion();
        }
      }
      case "nav":
        this.ctxHost?.navigate(op.page as string, op.params as Record<string, string>);
        return nul;
      case "ui.timer": {
        const ctx = this.ctxHost;
        if (!ctx) throw new Error("ui.timer: the app is not running");
        const o = (op.opts ?? null) as { label?: Words; seconds?: number; id?: string | null } | null;
        return serialize(plainTimerOf(await ctx.ui.timer(o ? { label: o.label as Words, seconds: Number(o.seconds), ...(o.id == null ? {} : { id: String(o.id) }) } : (o as never))) as unknown as Value);
      }
      case "ui.timers":
        return serialize(((await this.ctxHost?.ui.timers()) ?? []).map(plainTimerOf) as unknown as Value);
      case "ui.timer.control": {
        const verb = String(op.verb);
        const timer = ((await this.ctxHost?.ui.timers()) ?? []).find((t) => t.id === String(op.id));
        if (timer && (verb === "cancel" || verb === "pause" || verb === "resume")) await timer[verb]();
        return nul;
      }
      case "guests.add": {
        const added = await this.ctxHost?.guests.add(String(op.name));
        return serialize((added ? { ...added } : null) as unknown as Value);
      }
      case "guests.rename":
        await this.ctxHost?.guests.rename(String(op.id), String(op.name));
        return nul;
      case "guests.remove":
        await this.ctxHost?.guests.remove(String(op.id));
        return nul;
      case "cap.geo.current":
        return serialize((await this.ctxHost?.caps.geo?.current()) ?? null);
      // The camera: present only when `mediateCaps` granted it (the manifest, the person's consent).
      // The picture crosses as base64 — there is no Blob in QuickJS — and the wait is the person's.
      case "cap.camera.capture": {
        const camera = this.ctxHost?.caps.camera;
        if (!camera) throw new Error("Permission denied: camera");
        this.openQuestion();
        try {
          const shot = await camera.capture(op.source === "camera" || op.source === "library" ? { source: op.source } : undefined);
          if (!(shot instanceof Blob)) throw new Error("the camera gave no picture");
          if (shot.size > PICTURE_BYTES) throw new Error(`this picture is ${megabytes(shot.size)}; a shared app takes at most ${megabytes(PICTURE_BYTES)}`);
          // The picture stays here; the box gets its number. Handing it on then moves no bytes.
          // The app was closed while the camera was open: nothing is kept for a box that is gone.
          if (this.disposed) throw new HostFault("the app was closed", "closed");
          const id = `s${++this.shotSeq}`;
          this.shots.set(id, shot);
          // The oldest go first, by count and by what they weigh together; the one just taken stays.
          for (const old of this.shots.keys()) {
            if (old === id || (this.shots.size <= SHOTS_HELD && this.shotBytes() <= HELD_BYTES)) break;
            this.shots.delete(old);
          }
          return serialize({ shot: id, size: shot.size, mime: shot.type || null });
        } finally {
          this.closeQuestion();
        }
      }
      case "cap.notifications.schedule": {
        const n = op.n as { id: string; at: string; title: string; body?: string };
        await this.ctxHost?.caps.notifications?.schedule({ id: n.id, at: new Date(n.at), title: n.title, body: n.body });
        return nul;
      }
      case "cap.notifications.cancel":
        await this.ctxHost?.caps.notifications?.cancel(op.id as string);
        return nul;
      // AI (docs/23): present only when `mediateCaps` granted it. The shape, the person's consent and
      // the answer's validation are all in ai.ts; here bytes come back from base64. The wait is the
      // network's, so the call's budget pauses as it does for a question.
      case "cap.ai.extract":
      case "cap.ai.ask": {
        const ai = this.ctxHost?.caps.ai;
        if (!ai) throw new Error("Permission denied: AI");
        const images = (v: unknown): unknown => {
          const one = (i: unknown) => {
            // A capture, by its number: the picture the host kept, with the type the camera gave it.
            if (i && typeof i === "object" && (i as { __shot?: unknown }).__shot !== undefined) return this.shot((i as { __shot: unknown }).__shot);
            if (i && typeof i === "object" && (i as { __held?: unknown }).__held !== undefined) return this.handed((i as { __held: unknown }).__held);
            return i && typeof i === "object" && typeof (i as { __bytes?: unknown }).__bytes === "string" ? bytesOfBase64((i as { __bytes: string }).__bytes) : i ?? undefined;
          };
          // Counted before any of them is decoded: the fifth picture is refused, not read first.
          if (Array.isArray(v) && v.length > AI_LIMITS.images) throw new Error(`ctx.caps.ai: at most ${AI_LIMITS.images} images a call, not ${v.length}`);
          return v == null ? undefined : Array.isArray(v) ? v.map(one) : one(v);
        };
        this.openQuestion();
        try {
          if (kind === "cap.ai.extract") {
            const r = (op.req ?? {}) as { schema?: unknown; instructions?: string | null; text?: string | null; image?: unknown };
            return serialize((await ai.extract({ schema: r.schema as never, instructions: r.instructions ?? undefined, text: r.text ?? undefined, image: images(r.image) as never })) as Value);
          }
          const o = (op.opts ?? null) as { instructions?: string | null; image?: unknown } | null;
          return serialize(await ai.ask(String(op.prompt), o ? { instructions: o.instructions ?? undefined, image: images(o.image) as never } : undefined));
        } finally {
          this.closeQuestion();
        }
      }
      // Live connections (docs/28): `mediateCaps` decides — the manifest's hosts, the person's consent
      // once. Asking waits on the person, so the call's budget pauses.
      case "cap.socket.open":
      case "cap.socket.room": {
        await null; // out of the VM's turn before anything can call back into it
        const ctx = this.ctxHost;
        if (!ctx) throw new Error("no call is running");
        const o = (op.opts ?? null) as { protocols?: string[] | null; name?: string | null; keepWhileHidden?: string | null } | null;
        const keep = o?.keepWhileHidden != null ? { keepWhileHidden: String(o.keepWhileHidden) as KeepWhileHidden } : {};
        this.openQuestion();
        try {
          const info =
            kind === "cap.socket.open"
              ? await this.sockets.open(ctx, String(op.url), o ? { ...(o.protocols ? { protocols: o.protocols.map(String) } : {}), ...keep } : undefined)
              : await this.sockets.room(ctx, op.id == null ? undefined : String(op.id), o ? { ...(o.name != null ? { name: String(o.name) } : {}), ...keep } : undefined);
          return serialize(info as unknown as Value);
        } finally {
          this.closeQuestion();
        }
      }
      // Voice (docs/29): `mediateCaps` decides — the manifest, the person's consent once. Asking waits on the person.
      case "cap.speech.listen": {
        await null; // out of the VM's turn before anything can call back into it
        const ctx = this.ctxHost;
        if (!ctx) throw new Error("no call is running");
        const o = (op.opts ?? null) as { language?: string | null; interim?: boolean | null } | null;
        this.openQuestion();
        try {
          const info = await this.speech.listen(ctx, o ? { ...(o.language == null ? {} : { language: String(o.language) }), ...(o.interim == null ? {} : { interim: o.interim !== false }) } : undefined);
          return serialize(info as unknown as Value);
        } finally {
          this.closeQuestion();
        }
      }
      case "cap.socket.send": {
        await null;
        const d = (op.data ?? {}) as { t?: string; b?: string };
        await this.sockets.send(Number(op.sid), typeof d.t === "string" ? d.t : typeof d.b === "string" ? bytesOfBase64(d.b) : undefined);
        return nul;
      }
      case "media.url":
        return serialize((await this.ctxHost?.media.url(op.ref as { key: string; mime: string })) ?? "");
      // A picture the app holds (a capture, or bytes it made) into its own store, as in the realm.
      case "media.put": {
        const media = this.ctxHost?.media;
        if (!media) throw new Error("ctx.media.put: the app is not running, so there is no store to keep the picture in");
        const p = (op.bytes ?? {}) as { shot?: unknown; b?: unknown; mime?: unknown };
        const how = (op as { full?: unknown }).full === true ? { full: true } : undefined;
        if (p.shot !== undefined) return serialize({ ...(await media.put(this.shot(p.shot), how)) });
        if ((p as { held?: unknown }).held !== undefined) return serialize({ ...(await media.put(new Blob([this.handed((p as { held: unknown }).held) as BlobPart]), how)) });
        if (typeof p.b !== "string") throw new Error("ctx.media.put takes a picture: what ctx.caps.camera.capture() gave, or a Uint8Array");
        return serialize({ ...(await media.put(new Blob([bytesOfBase64(p.b) as BlobPart], { type: typeof p.mime === "string" ? p.mime : "" }), how)) });
      }
      // A held capture's bytes, for an app that reads them itself. Within what the box can take.
      case "shot.bytes": {
        const shot = this.shot(op.shot);
        const native = op.native === true && Boolean(this.vm.newArrayBuffer);
        // Asked before the picture is copied out of its Blob, not after.
        if (native) this.room(shot.size);
        else if (shot.size > BOX_BYTES) throw new Error(`this picture is ${megabytes(shot.size)}; at most ${megabytes(BOX_BYTES)} can be read here`);
        const bytes = new Uint8Array(await shot.arrayBuffer());
        if (this.disposed) throw new HostFault("the app was closed", "closed");
        return serialize(native ? { held: this.hold(bytes) } : base64OfBytes(bytes));
      }
      // The app's own folder (#252). No permission gate: the folder is this app's alone, and import /
      // export go through a dialog the person answers, which is the consent. Bytes travel as base64.
      case "files.list":
      case "files.stat":
      case "files.text":
      case "files.bytes":
      case "files.url":
      case "files.write":
      case "files.rename":
      case "files.remove":
      case "files.import":
      case "files.export": {
        const files = this.ctxHost?.files;
        if (!files) throw new Error("ctx.files is not available here");
        const file = op.file as string | { id: string };
        switch (kind) {
          case "files.list":
            return serialize(await files.list((op.folder as string | null) ?? undefined));
          case "files.stat":
            return serialize(await files.stat(file));
          case "files.text":
            return serialize(await files.text(file));
          case "files.bytes": {
            const bytes = await files.bytes(file);
            return serialize(bytes ? base64OfBytes(bytes) : null);
          }
          case "files.url":
            return serialize(await files.url(file));
          case "files.write": {
            const data = op.enc === "base64" ? bytesOfBase64(op.data as string) : (op.data as string);
            return serialize(await files.write(op.path as string, data, op.mime ? { mime: op.mime as string } : undefined));
          }
          case "files.rename":
            return serialize(await files.rename(file, op.to as string));
          case "files.remove":
            await files.remove(file);
            return nul;
          case "files.import": {
            const o = (op.opts ?? null) as { folder: string | null; accept: string | null; multiple: boolean } | null;
            this.openQuestion(); // a dialog the person answers: the call's budget pauses, as for ui.*
            try {
              return serialize(await files.import(o ? { folder: o.folder ?? undefined, accept: o.accept ?? undefined, multiple: o.multiple } : undefined));
            } finally {
              this.closeQuestion();
            }
          }
          default:
            this.openQuestion();
            try {
              await files.export(file);
            } finally {
              this.closeQuestion();
            }
            return nul;
        }
      }
      // Move a view that is on screen (`ctx.views`). One op for every verb on purpose: the set of
      // things a view can be told will grow, and each addition should be a case in the view's own
      // handler rather than another op here, another method in the harness, and a release of both.
      //
      // No permission gate: a map this app declared, on a page this app declared, showing this app's
      // records. Nothing crosses the app's boundary, so there is nothing to ask about.
      case "views.call": {
        const ctx = this.ctxHost;
        if (!ctx) return serialize(false);
        const page = op.page as string;
        const verb = op.verb as string;
        const arg = op.arg ?? undefined;
        if (verb === "map.flyTo") return serialize(await ctx.views.map(page).flyTo(arg as { center: [number, number]; zoom?: number }));
        if (verb === "map.fit") return serialize(await ctx.views.map(page).fit());
        if (verb === "map.select") return serialize(await ctx.views.map(page).select(String(arg)));
        if (verb === "map.open") return serialize(await ctx.views.map(page).open(String(arg)));
        return serialize(false);
      }
      default:
        throw new Error(`isolate bridge: unknown op ${kind}`);
    }
  }

  /** Fire-and-forget ops (toast/log/nav): synchronous so they are safe in promise continuations. */
  private handleSyncOp(opJson: string): void {
    // A box the engine has just refused memory is about to be stopped: nothing more is done for it.
    if (this.full()) return;
    const op = deserialize<Record<string, unknown>>(opJson);
    switch (op.op as string) {
      case "log":
        // eslint-disable-next-line no-console
        console.log(`[${this.definition.id}]`, ...((op.args as unknown[]) ?? []));
        return;
      case "ui.toast":
        this.ctxHost?.ui.toast(op.msg as Words);
        return;
      case "nav":
        this.ctxHost?.navigate(op.page as string, op.params as Record<string, string>);
        return;
      case "host.call": {
        // Answered later, never now: the VM is mid-execution while this runs.
        const id = op.id as string;
        const req = op.req as Record<string, unknown>;
        const opens = req?.op === "cap.socket.open" || req?.op === "cap.socket.room";
        const listens = req?.op === "cap.speech.listen";
        this.handleOp(req).then(
          (json) => {
            this.settle(id, true, json);
            // The box has the connection's number now: its events may follow.
            if (opens) this.sockets.ready(deserialize<BoxSocketInfo>(json).sid);
            if (listens) {
              const lid = deserialize<BoxSpeechInfo>(json).lid;
              this.listening.add(lid);
              this.openQuestion();
              this.speech.ready(lid);
            }
          },
          (e: unknown) => this.settle(id, false, errorForBox(e)),
        );
        return;
      }
      // Never on the spot: the VM is running, and what these set off may enter it again.
      case "cap.socket.ack":
        setTimeout(() => this.sockets.ack(Number(op.sid), Number(op.n), Number(op.bytes)), 0);
        return;
      case "cap.socket.close":
        setTimeout(() => this.sockets.close(Number(op.sid), op.code ?? undefined, op.reason ?? undefined), 0);
        return;
      case "cap.speech.stop":
        setTimeout(() => this.speech.stop(Number(op.lid)), 0);
        return;
      case "ui.progress": {
        // A bar is a handle inside the VM; out here it is an id, opened on first sight.
        const id = op.id as string;
        let bar = this.progress.get(id);
        if (!bar && this.ctxHost) {
          bar = this.ctxHost.ui.progress((op.label ?? "") as Words);
          this.progress.set(id, bar);
        }
        if (!bar) return;
        if (op.done) {
          bar.done();
          this.progress.delete(id);
        } else if (typeof op.fraction === "number") bar.update(op.fraction, (op.detail as string | null) ?? undefined);
        return;
      }
      case "cap.haptics.vibrate":
        void this.ctxHost?.caps.haptics?.vibrate(op.pattern as number | number[]);
        return;
      case "ui.drawsTimer": {
        // As keepAwake: a handle in the VM, an id out here; let go of with the box.
        const id = String(op.id);
        if (op.hold && !this.awake.has(id) && this.ctxHost && this.awake.size < 64) this.awake.set(id, this.ctxHost.ui.drawsTimer(String(op.timer)));
        else if (!op.hold) {
          this.awake.get(id)?.release();
          this.awake.delete(id);
        }
        return;
      }
      case "ui.keepAwake": {
        // Like a progress bar: a handle in the VM, an id out here.
        const id = String(op.id);
        if (op.hold && !this.awake.has(id) && this.ctxHost && this.awake.size < 32) this.awake.set(id, this.ctxHost.ui.keepAwake());
        else if (!op.hold) {
          this.awake.get(id)?.release();
          this.awake.delete(id);
        }
        return;
      }
      default:
        // Unknown sync op — ignore (fire-and-forget contract).
        return;
    }
  }

  installBridge(): void {
    const syncFn = this.vm.newFunction("__hostSync", (argHandle) => {
      this.handleSyncOp(this.vm.getString(argHandle));
      return this.vm.undefined;
    });
    this.vm.setProp(this.vm.global, "__hostSync", syncFn);
    syncFn.dispose();

    // A picture's bytes, as a buffer and not as text (see the harness's `bytesOut`). Synchronous and
    // authority-free: they only move bytes this box already has, or was already given, under a number.
    // Nothing of the box's runs inside them: an argument's type is asked first (reading a value as
    // a string would call its toString), and what they answer on a failure is a fixed sentence.
    const { newArrayBuffer, getArrayBuffer } = this.vm;
    if (newArrayBuffer && getArrayBuffer && this.vm.typeof) {
      const typeOf = (h: QuickJSHandle | undefined): string => (h ? this.vm.typeof!(h) : "undefined");
      const outFn = this.vm.newFunction("__hostBytesOut", (handle) => {
        try {
          if (typeOf(handle) !== "object") return this.vm.newString(NOT_BYTES);
          const view = getArrayBuffer.call(this.vm, handle!);
          try {
            const size = view.value.byteLength;
            if (size > PICTURE_BYTES) return this.vm.newString(`!these bytes are ${megabytes(size)}; at most ${megabytes(PICTURE_BYTES)}`);
            // Before the copy: a buffer there is no room for is never taken.
            const full = this.noRoom(size);
            if (full) return this.vm.newString(`!${full}`);
            // A copy: the view is the box's own memory, which moves.
            return this.vm.newString(this.hold(view.value.slice()));
          } finally {
            view.dispose();
          }
        } catch {
          return this.vm.newString(NOT_BYTES);
        }
      });
      this.vm.setProp(this.vm.global, "__hostBytesOut", outFn);
      outFn.dispose();
      const inFn = this.vm.newFunction("__hostBytesIn", (idHandle) => {
        try {
          if (typeOf(idHandle) !== "string") return this.vm.newString(NOT_ARRIVED);
          const bytes = this.handed(this.vm.getString(idHandle!));
          return newArrayBuffer.call(this.vm, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
        } catch {
          return this.vm.newString(NOT_ARRIVED);
        }
      });
      this.vm.setProp(this.vm.global, "__hostBytesIn", inFn);
      inFn.dispose();
    }

    // Formatting, answered on the spot (#302): the box has no `Intl`. Pure — `Intl` and the ICU
    // formatter over the arguments, in the host's locale — so it may be synchronous; its time counts
    // against the call's deadline like everything else inside `enter()`. Validation: format.ts.
    const pureFn = this.vm.newFunction("__hostPure", (argHandle) => {
      const ctx = this.ctxHost;
      return this.vm.newString(ctx ? hostPure(this.vm.getString(argHandle), ctx) : `${PURE_ERROR}no call is running`);
    });
    this.vm.setProp(this.vm.global, "__hostPure", pureFn);
    pureFn.dispose();
  }

  /** The definition as the person reads it, for messages about a value that does not fit. */
  private shown(): AppDefinition {
    return localize(this.definition, this.ctxHost?.locale);
  }

  /** A capture this box took, by the number it was given; only its own, and only while it is held. */
  private shot(id: unknown): Blob {
    const shot = typeof id === "string" ? this.shots.get(id) : undefined;
    if (!shot) throw new Error("that picture is no longer held: take it again, or keep it with ctx.media.put first");
    return shot;
  }

  private shotBytes(): number {
    let total = 0;
    for (const shot of this.shots.values()) total += shot.size;
    return total;
  }

  /** What the host keeps for this box right now, in bytes: for tests, and for anyone measuring. */
  heldBytes(): { crossing: number; shots: number } {
    return { crossing: this.crossingBytes, shots: this.shotBytes() };
  }

  /** Why `size` more bytes cannot be on their way now, or null when they can. Nothing is evicted to make room. */
  private noRoom(size: number): string | null {
    if (this.crossing.size >= CROSSING_HELD || this.crossingBytes + size > HELD_BYTES) {
      return `too many bytes are on their way at once (at most ${megabytes(HELD_BYTES)}): hand over what is waiting first`;
    }
    return null;
  }

  private room(size: number): void {
    const full = this.noRoom(size);
    if (full) throw new Error(full);
  }

  /** Keep bytes on their way across under a number, within the budget; a number is never used twice. */
  private hold(bytes: Uint8Array): string {
    this.room(bytes.byteLength);
    const id = `b${++this.shotSeq}`;
    this.crossing.set(id, bytes);
    this.crossingBytes += bytes.byteLength;
    return id;
  }

  /** Bytes on their way, taken once: what the box handed over (`__hostBytesOut`), or is about to read. */
  private handed(id: unknown): Uint8Array {
    const bytes = typeof id === "string" ? this.crossing.get(id) : undefined;
    if (!bytes) throw new Error(NOT_ARRIVED);
    this.crossing.delete(id as string);
    this.crossingBytes -= bytes.byteLength;
    return bytes;
  }

  /** Let go of everything on its way: nothing honest is in transit once no call is running. */
  private dropCrossing(): void {
    this.crossing.clear();
    this.crossingBytes = 0;
  }

  private capsAvailable(ctx: Ctx): string[] {
    return Object.keys(ctx.caps).filter((k) => (ctx.caps as Record<string, unknown>)[k] != null);
  }

  private openQuestion(): void {
    if (this.questionsOpen++ === 0) this.questionSince = Date.now();
  }
  private closeQuestion(): void {
    if (--this.questionsOpen === 0) this.questionMs += Date.now() - this.questionSince;
  }
  /** Milliseconds spent waiting on the person so far, including a question still open. */
  private waitedOnPeople(): number {
    return this.questionMs + (this.questionsOpen ? Date.now() - this.questionSince : 0);
  }

  /** An entry into the VM was cut short since the running call began (see `enter`, `invoke`). */
  private cutShort = false;
  private tooSlow(): HostFault {
    return new HostFault(`interrupted: the call did not finish within ${this.timeoutMs} ms`, "slow");
  }

  /**
   * The box asked for more memory than it may hold, and the engine refused it. That is the end of
   * this box: an engine with no memory left cannot be handed a string, let alone be trusted to carry
   * on, and its memory never shrinks while it lives. So it is closed here — which lets go of all it
   * held — every call waiting on it is told, and every later one gets the same answer.
   */
  private outOfRoom(): HostFault {
    if (this.spent) return this.spent;
    const limit = this.memory?.limit ?? 0;
    this.spent = new HostFault(`stopped: the app asked for more memory than a shared app may hold (${megabytes(limit)})`, "stopped");
    this.dispose();
    for (const tell of [...this.waiting]) tell(this.spent);
    return this.spent;
  }
  private full(): boolean {
    return this.memory?.refused() === true;
  }

  /** One synchronous entry into the VM, under the per-entry CPU budget, then the jobs it queued. */
  private enter(run: () => void): void {
    if (this.spent) throw this.spent;
    const deadline = Date.now() + this.timeoutMs;
    // Whether THIS entry was cut short: the engine's own error for it ("interrupted") says nothing
    // a person can be told, so what it throws is named for what happened — the call ran too long (#76).
    let interrupted = false;
    this.vm.runtime.setInterruptHandler(() => {
      // Refused memory ends the entry at once, whether or not the app's code caught the error.
      if (this.full()) return true;
      interrupted = Date.now() > deadline;
      if (interrupted) this.cutShort = true;
      return interrupted;
    });
    try {
      run();
      this.vm.runtime.executePendingJobs();
    } catch (e) {
      // Whatever it threw — the engine's "out of memory", a trap from an engine with none left.
      if (this.full()) throw this.outOfRoom();
      if (interrupted) throw this.tooSlow();
      throw e;
    } finally {
      if (!this.disposed) this.vm.runtime.removeInterruptHandler?.();
    }
    // The app's code may have caught the refusal and returned as if nothing happened.
    if (this.full()) throw this.outOfRoom();
  }

  /** One connection event into the box. True when the app took it (or it needs no ack); false when held. */
  private socketIn(ev: BoxSocketEvent): boolean {
    if (this.disposed) return true;
    const wire =
      ev.kind === "message"
        ? { sid: ev.sid, kind: "message", ...(typeof ev.data === "string" ? { t: ev.data } : { b: base64OfBytes(ev.data) }) }
        : ev;
    let taken = "1";
    try {
      this.enter(() => {
        const h = this.vm.unwrapResult(this.vm.evalCode(`globalThis.__potyro.sock(${JSON.stringify(JSON.stringify(wire))})`));
        taken = this.vm.getString(h);
        h.dispose();
      });
    } catch (e) {
      // The app's callback threw at the top level or ran out of budget: that message is spent.
      console.warn(`[${this.definition.id}] a socket callback failed:`, e);
    }
    return ev.kind !== "message" || taken !== "0";
  }

  /** One listening event into the box. */
  private speechIn(ev: BoxSpeechEvent): void {
    if (this.disposed) return;
    try {
      this.enter(() => {
        const h = this.vm.unwrapResult(this.vm.evalCode(`globalThis.__potyro.speech(${JSON.stringify(JSON.stringify(ev))})`));
        h.dispose();
      });
    } catch (e) {
      console.warn(`[${this.definition.id}] a speech callback failed:`, e);
    }
  }

  /** A host call's answer, handed back to the promise waiting for it inside the VM. */
  private settle(id: string, ok: boolean, json: string): void {
    if (this.disposed) return;
    try {
      this.enter(() => {
        this.vm.unwrapResult(this.vm.evalCode(`globalThis.__potyro.settle(${JSON.stringify(id)}, ${ok}, ${JSON.stringify(json)})`)).dispose();
      });
    } catch (e) {
      // The continuation ran out of budget or threw at the top level; the call waiting on it
      // reports that through its own timeout. Nothing here can hand the error to app code.
      console.warn(`[${this.definition.id}] isolate continuation failed:`, e);
    }
  }

  /**
   * Invoke `globalThis.__potyro.call(payload)` and return its value. The budget is wall-clock time
   * spent by the call — its own code and the host calls it waits on — but not the time a question
   * is open for the person: a form can take a minute, and that is not the app running away.
   */
  private async invoke(payload: Record<string, unknown>, ctx: Ctx): Promise<Value> {
    this.ctxHost = ctx;
    // Records are resolved out here: a member's name, a guest, come from this call's ctx.
    this.resolveDeps.ctx = ctx;
    const code = `globalThis.__potyro.call(${JSON.stringify(serialize(payload))})`;
    let handle: QuickJSHandle | null = null;
    let settled!: Promise<{ error?: QuickJSHandle; value?: QuickJSHandle }>;
    this.cutShort = false;
    this.running++;
    try {
      this.enter(() => {
        handle = this.vm.unwrapResult(this.vm.evalCode(code));
        settled = this.vm.resolvePromise(handle);
      });
    } catch (e) {
      this.ended();
      throw e;
    }

    const started = Date.now();
    const waitedBefore = this.waitedOnPeople();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      const check = (): void => {
        const used = Date.now() - started - (this.waitedOnPeople() - waitedBefore);
        if (used >= this.timeoutMs) reject(new HostFault(`isolate call timed out after ${this.timeoutMs} ms`, "slow"));
        else timer = setTimeout(check, Math.max(10, this.timeoutMs - used));
      };
      timer = setTimeout(check, this.timeoutMs);
    });
    timedOut.catch(() => {});
    // Stopped under this call, from another entry (a host call's answer going back in).
    let tell!: (why: HostFault) => void;
    const stopped = new Promise<never>((_, reject) => void (tell = reject));
    stopped.catch(() => {});
    this.waiting.add(tell);
    try {
      const resolved = await Promise.race([settled, timedOut, stopped]);
      const valueHandle = this.vm.unwrapResult(resolved);
      const out = this.vm.getString(valueHandle);
      valueHandle.dispose();
      const parsed = deserialize<{ ok: boolean; value?: Value; error?: string; name?: unknown; code?: unknown; refusal?: unknown }>(out);
      // What the app's code threw, as it said it: no prefix naming the box (#76).
      if (!parsed.ok) throw new AppCodeError(thrownFrom(parsed));
      return parsed.value ?? null;
    } catch (e) {
      if (this.spent) throw this.spent;
      // Reading the answer out is the engine's work too: with no memory left, that is what failed.
      if (this.full()) throw this.outOfRoom();
      // An async function cut short surfaces as its promise rejected with the engine's "interrupted".
      if (this.cutShort && !(e instanceof AppCodeError) && !(e instanceof HostFault)) throw this.tooSlow();
      throw e;
    } finally {
      clearTimeout(timer);
      this.waiting.delete(tell);
      this.ended();
      if (!this.disposed) (handle as QuickJSHandle | null)?.dispose();
      // ctxHost is left as it is: an action that awaited a question resumes after this call has
      // returned, and its host calls still need a ctx of this app.
    }
  }

  /**
   * A call ended — it settled, threw or was cut short. Bytes on their way are taken within the tick
   * they were made in, so once the last running call is over, whatever is left was never going to be
   * taken: it is dropped, and a box cannot leave the host holding it.
   */
  private ended(): void {
    if (--this.running <= 0) {
      this.running = 0;
      this.dropCrossing();
    }
  }

  private base(ctx: Ctx): Record<string, unknown> {
    // Identity crosses as plain data (KA-18). `me` is a value, not a handle, so an isolate cannot
    // reach back through it; `space.invite()` is deliberately NOT sent, because minting an invite is
    // host-mediated UI — untrusted code that could call it could hand the space away silently.
    return {
      params: ctx.params,
      nowIso: ctx.now().toISOString(),
      capsAvailable: this.capsAvailable(ctx),
      me: ctx.me,
      space: ctx.space ? { id: ctx.space.id, role: ctx.space.role, members: ctx.space.members } : undefined,
      people: ctx.people.map((p) => ({ id: p.id, name: p.name, ...(p.guest ? { guest: true } : {}) })),
      // The selection is plain resolved data, like `record` — nothing to reach back through.
      scope: ctx.scope,
      // Which language the words are in, so `ctx.locale` and `ctx.t(words)` never leave the box.
      words: { locale: ctx.locale, language: this.definition.language, languages: this.definition.languages, formatLocale: ctx.format.locale, catalog: Boolean(catalogFor(this.definition, ctx.locale)) },
    };
  }

  async callComputed(entity: string, key: string, record: Resolved, ctx: Ctx): Promise<Value> {
    return this.invoke({ kind: "computed", entity, key, record, ...this.base(ctx) }, ctx);
  }
  async callAction(entity: string, key: string, record: Resolved, ctx: Ctx, input?: unknown): Promise<void> {
    await this.invoke({ kind: "action", entity, key, record, input, ...this.base(ctx) }, ctx);
  }
  async callFilter(pageId: string, record: Resolved, ctx: Ctx): Promise<boolean> {
    return Boolean(await this.invoke({ kind: "filter", pageId, record, ...this.base(ctx) }, ctx));
  }
  async callViewOption(pageId: string, key: string, ctx: Ctx): Promise<Value> {
    return this.invoke({ kind: "viewOption", pageId, key, ...this.base(ctx) }, ctx);
  }
  async callSort(pageId: string, a: Resolved, b: Resolved, ctx: Ctx): Promise<number> {
    // The real ctx (#133): a sort may read the selection, the page's chips or the user's position.
    return Number(await this.invoke({ kind: "sort", pageId, a, b, ...this.base(ctx) }, ctx));
  }
  async callPageOption(pageId: string, key: string, ctx: Ctx): Promise<Value> {
    return this.invoke({ kind: "pageOption", pageId, key, ...this.base(ctx) }, ctx);
  }
  async callBinding(ref: BindingRef, record: Resolved, ctx: Ctx): Promise<Value> {
    const payload =
      ref.kind === "view"
        ? { kind: "binding", refKind: "view", pageId: ref.page, path: ref.path, record, ...this.base(ctx) }
        : { kind: "binding", refKind: "reminder", id: ref.id, path: ref.path, record, ...this.base(ctx) };
    return this.invoke(payload, ctx);
  }
  async callSummary(pageId: string, index: number, rows: Resolved[], ctx: Ctx): Promise<Value> {
    // The whole filtered set crosses in one payload. At personal scale (docs/01: thousands, not
    // millions) that is cheaper than N per-row round trips through the string bridge.
    return this.invoke({ kind: "summary", pageId, index, rows, ...this.base(ctx) }, ctx);
  }
  async callPageAction(pageId: string, index: number, ctx: Ctx): Promise<void> {
    await this.invoke({ kind: "pageAction", pageId, index, ...this.base(ctx) }, ctx);
  }
  async callAggregate(pageId: string, rows: Resolved[], ctx: Ctx): Promise<Value> {
    // Same one-payload trade as `callSummary`: the whole filtered set crosses once rather than N
    // times, which at personal scale is much cheaper than per-row round trips.
    return this.invoke({ kind: "aggregate", pageId, rows, ...this.base(ctx) }, ctx);
  }

  async callFold(pageId: string, path: string, rows: Resolved[], ctx: Ctx): Promise<Value> {
    return this.invoke({ kind: "fold", pageId, path, rows, ...this.base(ctx) }, ctx);
  }

  async callFieldDefault(entity: string, field: string, ctx: Ctx): Promise<Value> {
    // The definition out here carries the sentinel string where the function was; the function
    // itself is only callable inside the VM.
    return this.invoke({ kind: "fieldDefault", entity, key: field, ...this.base(ctx) }, ctx);
  }

  /** The draft crosses as JSON and the answer comes back as JSON: unchecked here (see `runFill`). */
  async callFill(entity: string, index: number, draft: Record<string, unknown>, ctx: Ctx): Promise<unknown> {
    return this.invoke({ kind: "fill", entity, index, draft, ...this.base(ctx) }, ctx);
  }

  async callTile(ctx: Ctx): Promise<Value> {
    return this.invoke({ kind: "tile", ...this.base(ctx) }, ctx);
  }

  async callDemo(ctx: Ctx): Promise<void> {
    await this.invoke({ kind: "demo", ...this.base(ctx) }, ctx);
  }

  async reminderWhen(id: string, record: Resolved, ctx: Ctx): Promise<Date | null> {
    const v = await this.invoke({ kind: "reminderWhen", id, record, ...this.base(ctx) }, ctx);
    return v == null ? null : v instanceof Date ? v : new Date(String(v));
  }
  customView(): null {
    return null; // docs/05: custom views run only for trusted apps
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sockets.endAll("left", "the app was closed");
    for (const [, held] of this.awake) held.release();
    this.awake.clear();
    this.speech.endAll();
    this.shots.clear();
    this.dropCrossing();
    const vm = this.vm;
    // The engine's memory is let go with the last reference to it, and this was one: whoever still
    // holds this app (a screen that has not unmounted yet) no longer holds up to the limit with it.
    this.vm = closedVm(this.spent);
    this.memory = null;
    try {
      vm.dispose();
    } catch (e) {
      // An engine stopped for want of memory may not manage even this; its memory goes all the same.
      if (!this.spent) throw e;
    }
  }
}

/**
 * An error for the box: its message — and, when it has them, its class name, its `code` (a socket's
 * "denied") and a refused write as data (#76), which the harness restores.
 */
function errorForBox(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  const { name, code, refusal } = thrownOf(e);
  if (code === undefined && !refusal && name === "Error") return message;
  return JSON.stringify({ __err: message, ...(code !== undefined ? { code } : {}), ...(name !== "Error" ? { name } : {}), ...(refusal ? { refusal } : {}) });
}

/** What stands where a closed box's engine was: any use of it says why it is gone. */
function closedVm(spent: HostFault | null): QuickJSAsyncContextLike {
  return new Proxy({} as QuickJSAsyncContextLike, {
    get() {
      throw spent ?? new HostFault("the app was closed", "closed");
    },
  });
}

/** Build the untrusted loader. Each loaded app gets its own isolate: its own engine, in its own memory. */
export function createIsolateLoader(opts: IsolateLoaderOptions) {
  const memory = opts.memoryLimitBytes ?? DEFAULT_MEMORY;
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT;
  const loadTimeout = opts.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT;

  return async function loadIsolated(args: { code: string; provenance: Provenance }): Promise<LoadedApp> {
    const room = boxMemory(memory);
    const vm = await opts.newContext(room.memory);
    if (!room.used()) {
      vm.dispose();
      throw new HostFault("the isolate was not built on the memory it was given: nothing would bound what the app holds", "fault");
    }
    // The engine's own limit, for what it is worth here: one allocation larger than it is refused
    // without the memory growing first. The total is `room`'s to hold (bounded-memory.ts).
    vm.runtime.setMemoryLimit(room.limit);

    // The candidate's module body runs in step 1 below (`evalCode(args.code)`) — before any
    // `call()` has happened, so `invoke()`'s per-call interrupt handler (further down) has not been
    // installed yet. Without a deadline here too, a bundle whose TOP LEVEL never returns (e.g.
    // `while (true) {}` outside any function) would hang forever with no budget applied at all: the
    // isolate is untrusted precisely because its code has not been reviewed, so "no deadline yet" is
    // not a safe state for even one eval. Cover the whole load with its own budget (`loadTimeout`),
    // independent of the per-call budget `invoke()` uses later — see `loadTimeoutMs` on
    // `IsolateLoaderOptions` for why they must differ.
    const deadline = Date.now() + loadTimeout;
    vm.runtime.setInterruptHandler(() => room.refused() || Date.now() > deadline);
    try {
      // 1) Run the app bundle: it must set globalThis.__potyroApp to the app definition.
      const appRes = vm.evalCode(args.code);
      vm.unwrapResult(appRes).dispose();

      // 2) Read the declarative definition out (structure only; functions stay in the VM).
      const defRes = vm.evalCode(
        "JSON.stringify(globalThis.__potyroApp, (k, v) => (typeof v === 'function' ? '__potyro_fn__' : v))",
      );
      const defHandle = vm.unwrapResult(defRes);
      const raw = deserialize<AppDefinition>(vm.getString(defHandle));
      // The guest's `defineApp` brands and validates; the normalisation the real one does — a
      // layout page's `view` is its first item's (#105) — is repeated here, so the shell reads the
      // same shape whether the app ran directly or in the isolate.
      const definition: AppDefinition = {
        ...raw,
        pages: (raw.pages ?? []).map((p) => (p.view ? p : { ...p, view: p.layout!.items[0]!.view })),
      };
      defHandle.dispose();

      // 3) Install the harness (ctx bridge + __potyro.call).
      const app = new IsolateLoadedApp(vm, definition, opts.store, timeout, room);
      app.installBridge();
      const harnessRes = vm.evalCode(HARNESS_SOURCE);
      vm.unwrapResult(harnessRes).dispose();

      // Success: `app` now owns `vm` and disposes it via `app.dispose()`. Only the interrupt
      // handler — a property of this load, not of the VM's lifetime — needs clearing here.
      vm.runtime.removeInterruptHandler?.();
      return app;
    } catch (e) {
      // A failed load is now the COMMON case, not the rare one (the deadline above is what makes
      // it fail instead of hang). Nothing else holds a handle to `vm` on this path — `IsolateLoadedApp`
      // was never constructed, or was abandoned before being returned — so without disposing here,
      // every killed runaway, OOM, or syntax error strands its whole QuickJS runtime (up to its memory limit)
      // for the page's lifetime. That used to be a rare event; an agent loop retrying up to 8
      // candidates per bug, each calling `verifyCandidate`, makes it routine. Clear the interrupt
      // handler before disposing (disposing first would free the runtime pointer it needs), then
      // rethrow so the caller still sees the original failure.
      const full = room.refused();
      try {
        vm.runtime.removeInterruptHandler?.();
        vm.dispose();
      } catch (gone) {
        if (!full) throw gone;
      }
      if (full) throw new HostFault(`stopped: the app asked for more memory than a shared app may hold (${megabytes(room.limit)})`, "stopped");
      throw e;
    }
  };
}

/** A timer handle as the data that crosses (its methods do not). */
function plainTimerOf(t: UiTimer): TimerData {
  return { id: t.id, label: t.label, seconds: t.seconds, endsAt: t.endsAt ? t.endsAt.toISOString() : null, left: t.left, paused: t.paused };
}
