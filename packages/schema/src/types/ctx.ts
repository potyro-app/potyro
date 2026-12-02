// `ctx` — the host API surface (docs/04). This is *the* contract: every host power reaches
// app code only through `ctx`. Growing the system means growing this interface, never adding
// language features to a DSL (there is no DSL).
//
// `ctx` is constructed by the host (WP2). Its data/time/storage/ui/nav members are always
// present; its `caps` members are real+unmediated for trusted apps and mediated (or absent)
// for untrusted apps. App code sees the same interface either way — authority is what differs.

import type { FileInfo, FileRef, Geo, Id, MediaRef, Resolved, Value } from "./core.js";
import type { Field } from "./fields.js";
import type { Language, Words } from "./words.js";
import type { AiValue } from "./infer.js";
import type { Face, FaceOptions, FacesFailure } from "./faces.js";
import type { Room, RoomOptions, Socket, SocketOptions } from "./sockets.js";
import type { SpeechCapability } from "./speech.js";

/** Query spec for `ctx.query` — JS predicates run in-memory over resolved rows. */
export interface QuerySpec {
  filter?: (r: Resolved) => boolean;
  sort?: (a: Resolved, b: Resolved) => number;
  limit?: number;
  offset?: number;
}

export interface CameraCapability {
  capture(opts?: { source?: "camera" | "library" }): Promise<Blob>;
  /** Live frames for a custom view (docs/25). Trusted apps only; one session per device; rejects with `code`. */
  live?(opts?: LiveCameraOptions): Promise<LiveCamera>;
}

export type LiveCameraOptions = { facing?: "user" | "environment"; width?: number; height?: number; faces?: boolean | FaceOptions };  // ideal px, 640×480
export type LiveCameraStop = "app" | "person" | "hidden" | "closed" | "ended" | "replaced";
export type LiveCameraFailure = "denied" | "missing" | "busy" | "hidden" | "failed";
/**
 * A frame: `time` (ms, the video's clock), its size, and with `faces` the faces found and
 * `facesTime`, the `time` of the frame they were found in (`time - facesTime` is how stale they are;
 * equal with `faces: { sameFrame: true }`, which also hands `frame`, that frame's still, only valid
 * inside the callback).
 */
export type LiveFrameInfo = { time: number; width: number; height: number; faces?: Face[]; facesTime?: number; facesFailed?: FacesFailure; frame?: ImageBitmap };

/** A running live camera. Frames are not mirrored; it stops when the page is hidden or the app is left. */
export interface LiveCamera {
  readonly video: HTMLVideoElement; readonly stream: MediaStream; readonly facing: "user" | "environment";
  readonly width: number; readonly height: number; readonly active: boolean;
  /** What draws on this device: `"gpu"`, or `"software"` (no real graphics chip: a VM, a blocked driver) — draw less, smaller. */
  readonly graphics: "gpu" | "software" | "unknown";
  onFrame(cb: (video: HTMLVideoElement, info: LiveFrameInfo) => void): () => void;
  snap(opts?: { type?: "image/jpeg" | "image/png" | "image/webp"; quality?: number }): Promise<Blob>;
  onStop(cb: (why: LiveCameraStop) => void): () => void;
  stop(): void;
}

export interface NotificationCapability {
  schedule(n: { id: string; at: Date; title: string; body?: string }): Promise<void>;
  cancel(id: string): Promise<void>;
  supportsExactScheduling: boolean;
}

export interface GeoCapability {
  current(): Promise<{ lat: number; lng: number }>;
}

export interface FileCapability {
  pick(): Promise<Blob>;
  save(name: string, data: Blob): Promise<void>;
}

export interface NetworkCapability {
  fetch(input: string, init?: RequestInit): Promise<Response>;
  /** A live connection to a `wss://` server (docs/28): resolves once open, rejects with a `code` (SocketFailure). */
  socket(url: string, opts?: SocketOptions): Promise<Socket>;
  /** Join a room on Potyro's rooms relay — a new one without `id` — for live multiplayer (docs/28). */
  room(id?: string, opts?: RoomOptions): Promise<Room>;
}

/** Haptic feedback (docs/04). `pattern` follows the Web Vibration API. */
export interface HapticsCapability {
  vibrate(pattern?: number | number[]): Promise<void>;
}

/** `ctx.caps.ai.extract`'s answer shape (docs/23): a leaf ("number?" may be null; a date is "YYYY-MM-DD"), one of a list, `[shape]`, or `{ key: shape }`. */
export type AiLeaf = "text" | "number" | "boolean" | "date";
export type AiShape = AiLeaf | `${AiLeaf}?` | { readonly oneOf: readonly string[]; readonly optional?: boolean } | readonly [AiShape] | { readonly [key: string]: AiShape };

/** A picture: a camera Blob, bytes, a `file` field's value or a path in `ctx.files`, a `media` field's value. */
export type AiImage = Blob | Uint8Array | FileRef | MediaRef | string;

export interface AiExtractRequest<S extends AiShape> {
  schema: S;
  /** What this is and what to take from it: "A shop receipt. One item per line bought." */
  instructions?: string;
  image?: AiImage | readonly AiImage[];
  text?: string;
}

/**
 * AI for the app's own work (docs/23). Sends only what the call names; the answer is checked against
 * `schema` and typed from it. Needs `permissions: { ai: true }`. Throws words for the person.
 */
export interface AiCapability {
  extract<const S extends AiShape>(req: AiExtractRequest<S>): Promise<AiValue<S>>;
  ask(prompt: string, opts?: { image?: AiImage | readonly AiImage[]; instructions?: string }): Promise<string>;
}

/**
 * Native capabilities as app code sees them. Each member is optional: for an untrusted app it
 * is `undefined` unless the permission was declared *and* granted, and when present it may be
 * a mediated (scoped/rate-limited) wrapper. Trusted apps get all of them, unmediated.
 */
export interface Caps {
  camera?: CameraCapability;
  notifications?: NotificationCapability;
  geo?: GeoCapability;
  haptics?: HapticsCapability;
  filesystem?: FileCapability;
  network?: NetworkCapability;
  /** AI for the app's own work (docs/23). Needs `permissions: { ai: true }`. */
  ai?: AiCapability;
  /** Voice input, live words as the person speaks (docs/29). Needs `permissions: { speech: true }`. */
  speech?: SpeechCapability;
}

/**
 * A person — you, or someone you share a space with (KA-18, ADR D2 amended).
 *
 * `id` is a cojson account id, stable for life. It is the *provable* identity: cojson signs every
 * transaction with the account that made it, which is what lets `createdBy` mean something in a
 * shared ledger. An id an app could write into a field would be forgeable by any member.
 */
export interface Person {
  id: Id;
  name: string;
  guest?: true; // not joined yet: see ctx.guests
}

/** What a member may do in a space (ADR D3). */
export type SpaceRole = "admin" | "writer" | "reader";

export interface Member extends Person {
  role: SpaceRole;
}

/**
 * The space this app's data lives in — present only when the app is synced (ADR D3).
 *
 * Absent for a solo app, which is the default. App code should read `ctx.space?.members ?? [ctx.me]`
 * rather than branching on whether sync exists: solo is "a space with one member", not a different
 * world.
 */
export interface Space {
  id: Id;
  members: readonly Member[];
  /** This device's own role in the space. */
  role: SpaceRole;
  /**
   * Mint an invite link. Host-mediated: the shell owns the UI and the admin check, because an app
   * that could silently mint invites could silently hand its data to someone.
   */
  invite(): Promise<string>;
}

/**
 * Placeholder people (`Person.guest`): name the people of a group before they join — "Ana", "Tom" —
 * so expenses, chores or turns can name them from day one. When someone joins the shared app they
 * can say which guest they are, and every record naming that guest names them from then on (no
 * record is rewritten; it reads as them). Everyone in the app sees the same guests.
 *
 * Anyone who can change the app may add one. Renaming and removing are for whoever added that guest,
 * or the app's owner; anything else throws words for the person. Works the same in a solo app (the
 * guests move with it when it is shared) and sealed.
 */
export interface CtxGuests {
  /** Add a guest (a name, at most 60 characters). Store `guest.id` in a `member` field. */
  add(name: string): Promise<Person>;
  rename(id: Id, name: string): Promise<void>;
  /** Take a guest off the list. Records that name it still read with its name. */
  remove(id: Id): Promise<void>;
}

/**
 * One change to a collaborative text (`ctx.text`): put `insert` in at `at`, or take out `[from, to)`.
 * Positions count UTF-16 units of the text as this caller last read it, like `String.slice`.
 */
export type TextEdit = { at: number; insert: string } | { from: number; to: number };

/**
 * A stretch of a collaborative text typed by one person. `by` is their account id (a `Person.id`,
 * so `ctx.people` names them), or `null` where nobody is recorded — text written before the app was
 * shared, in a store that keeps no authorship.
 */
export interface TextRun {
  text: string;
  by: string | null;
}

/** A `text` field with `collaborative: true`, edited as changes rather than as a whole (docs/04 "Writing together"). */
export interface CtxText {
  /**
   * Apply `edits`, in order, each against the text as the ones before it left it. Resolves to the
   * record after. `base` is the text the positions count in — what this caller showed when it
   * worked them out; others' keystrokes may have landed since, and the host moves the positions
   * onto the text as it is now (an editor passes it on every call). Without it, positions are taken
   * as they are.
   */
  edit(edits: TextEdit[], opts?: { base?: string }): Promise<Resolved>;
  /** The whole text as runs, each with who typed it, in order. `[]` for an empty text. */
  runs(): Promise<TextRun[]>;
  /**
   * An opaque anchor that follows the character at `at` through everyone's later edits — the start
   * of a comment's range, a bookmark. `at` equal to the length anchors the end of the text. Keep it
   * in a text field of a record.
   */
  anchor(at: number): Promise<string>;
  /** Where an anchor's character is now, or `null` once that character has been deleted. */
  index(anchor: string): Promise<number | null>;
}

/** App-scoped key/value storage, separate from entity records. */
export interface CtxStorage {
  get<T = unknown>(k: string): Promise<T | null>;
  set(k: string, v: unknown): Promise<void>;
  delete(k: string): Promise<void>;
  keys(prefix?: string): Promise<string[]>;
}

/** UI affordances provided by the shell (docs/04). */
/** One choice in `ui.sheet` / `ui.menu`. A destructive item is shown last, in red. */
export interface UiItem<T = string> {
  id: T;
  label: Words;
  detail?: Words;
  /** A Lucide name. */
  icon?: string;
  destructive?: boolean;
}

/** A running `ui.progress` bar. */
export interface UiProgress {
  /** `fraction` from 0 to 1; `detail` replaces the count on the right ("24 of 40"). */
  update(fraction: number, detail?: string): void;
  done(): void;
}

/** A screen kept on by `ui.keepAwake`. */
export interface UiKeepAwake {
  /** Let the screen sleep again. Leaving the app does this too; calling it twice is fine. */
  release(): void;
}

/** What `ui.timer` starts: a countdown with a label. */
export interface UiTimerOptions {
  /** What it is for, shown on the chip and in the notification: "Rest", "Simmer the sauce". */
  label: Words;
  /** How long, in seconds: 1 to 86,400 (a day). */
  seconds: number;
  /**
   * Name it to have one of it: starting a timer with the id of one that is running replaces it
   * ("rest" restarts the rest timer rather than adding a second). Without one, every call is new.
   */
  id?: string;
}

/**
 * A countdown the shell keeps (`ui.timer`). It goes on when the person changes page, leaves the app,
 * or locks the phone: a chip shows it on every page and on the home screen, and a notification rings
 * at the end (on the web, the moment Potyro is in front again when the browser could not ring).
 * The person can pause or stop it from the chip. A snapshot: read `ui.timers()` again for news.
 */
export interface UiTimer {
  readonly id: string;
  /** In the language the app is shown in. */
  readonly label: string;
  readonly seconds: number;
  /** When it ends; `null` while paused. */
  readonly endsAt: Date | null;
  /** Seconds left when this was read (the frozen amount, while paused). */
  readonly left: number;
  readonly paused: boolean;
  /**
   * Whole seconds left now — or at `at` — rounded up, exactly as the chip counts: draw this and a
   * countdown on the page agrees with the chip to the second. While paused, what was left.
   */
  secondsLeft(at?: Date | number): number;
  cancel(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
}

/** What `ui.drawsTimer` hands back. */
export interface UiDrawnTimer {
  /** The page no longer draws it: its chip shows again. Leaving the page or the app does this too; twice is fine. */
  release(): void;
}

/** Takes `Words` wherever it takes words. */
export interface CtxUi {
  toast(msg: Words): void;
  /**
   * `ok` names the button ("Delete"); `destructive` makes it red; `detail` is a quieter second line.
   *
   * `cancel` names the other button — worth naming whenever both answers are real choices ("Delete
   * them" / "Move them up") rather than an action and a way out of it.
   */
  confirm(msg: Words, opts?: { detail?: Words; ok?: Words; cancel?: Words; destructive?: boolean }): Promise<boolean>;
  prompt(msg: Words, opts?: { default?: string }): Promise<string | null>;
  pick<T>(items: T[], opts?: { label?: (t: T) => string; multi?: boolean }): Promise<T | T[] | null>;
  /** A short list of choices: a bottom sheet on a phone, a small dialog on a wide screen. Null when dismissed. */
  sheet<T = string>(opts: { title?: Words; items: UiItem<T>[] }): Promise<T | null>;
  /** The same, hanging under the button that ran the action on a wide screen (a sheet on a phone). */
  menu<T = string>(opts: { title?: Words; items: UiItem<T>[] }): Promise<T | null>;
  /** Several values at once, with the record form's controls. Relations come back as ids; null when cancelled. */
  form<T = Record<string, unknown>>(opts: { title: Words; fields: Record<string, Field>; initial?: Partial<T>; submit?: Words }): Promise<T | null>;
  /** A progress bar for a long action. */
  progress(label: Words): UiProgress;
  /**
   * Hand words, an http(s) link and/or files on: share sheet, Copy or Save a copy, after showing what
   * goes (pictures previewed). The person picks where, so no permission. `true` when copied, shared
   * or saved, `false` when closed. At most 10 files, 25 MB together.
   *
   * `app` instead of `url`: a link to THIS app, opening `page` with `params` (docs/24 §11) — on the
   * other person's own copy when they have one, else as a demo they can keep, which then lands there.
   * The page must declare the params (`link: { params: [...] }`); values are text. A link only opens
   * the page: nothing runs because of it.
   */
  share(opts: { text?: Words; url?: string; title?: Words; app?: ShareAppLink; record?: RecordLink; files?: ShareFile[] }): Promise<boolean>;
  /**
   * Keep the screen on while a page needs watching — a recipe being cooked, a workout under way —
   * until `release()`, or until the person leaves the app. No permission: it only stops the screen
   * dimming, and only while Potyro is in front.
   */
  keepAwake(): UiKeepAwake;
  /**
   * Start a countdown the shell keeps for the app: it survives a page change and a locked screen
   * (see `UiTimer`). Several can run at once; at most 10 per app.
   */
  timer(opts: UiTimerOptions): Promise<UiTimer>;
  /** This app's timers that are running or paused, soonest first. */
  timers(): Promise<UiTimer[]>;
  /**
   * This page draws the timer `id` itself (its own countdown, on screen): until `release()`, the
   * shell leaves out that timer's chip, so the countdown is not shown twice. Call it while the page
   * shows the countdown — in a React effect, releasing in its cleanup. The timer still counts and
   * rings; its chip shows on the app's other pages, when it has rung, and once the page goes.
   */
  drawsTimer(id: string): UiDrawnTimer;
}

/** A link to the app making it: which page it opens, and with what (docs/24 §11). */
export interface ShareAppLink {
  page: string;
  params?: Record<string, string>;
}

/**
 * A link to ONE record of an entity declared `share: "record"` (docs/24 §12): whoever opens it gets
 * that record live, with the records that point at it, and nothing else. `role` `"writer"` (default)
 * or `"reader"`; only the record's maker (or the app's admin) makes one. `page`/`param`: where to land.
 */
export interface RecordLink {
  entity: string;
  id: Id;
  role?: "writer" | "reader";
  page?: string;
  /** The page's link param that takes the record's id (`link: { params: [...] }`). */
  param?: string;
}

/** What this device may do with one record: look, change it, or also invite others to it (docs/24 §12). */
export type Access = "reader" | "writer" | "admin";

/**
 * A file for `ctx.ui.share`: a picture or file the app made (a Blob — `cam.snap()`, `canvas.toBlob` — bytes, or
 * a File, which keeps its name), a file in the app's folder (a `file` field's value, a `FileInfo`), or
 * a photo field's value.
 */
export type ShareFile = Blob | Uint8Array | FileRef | MediaRef;

/**
 * A map that is on screen right now.
 *
 * Every method answers whether it happened: `false` when that page is not the one open (its view is
 * not mounted, so there is nothing to move) — never a crash, and never silence.
 */
export interface MapViewControl {
  /** Move the map. `zoom` is left alone when omitted, so this pans without throwing away the scale. */
  flyTo(to: { center: [number, number]; zoom?: number }): Promise<boolean>;
  /** Frame everything currently pinned — the "show me all of it" button. */
  fit(): Promise<boolean>;
  /** Bring this record's pin to the front — its card too, where the map has a strip — and the map to it. */
  select(id: Id): Promise<boolean>;
  /** Open this record the way a tap on its pin would: its page, over the map. */
  open(id: Id): Promise<boolean>;
}

/**
 * Reach a view that is open and change what it is showing.
 *
 * A map opens on its `camera`, read ONCE when the view opens — the right default, and a dead end for
 * everything afterwards. This is how an app moves one later. Addressed by PAGE id and resolved when
 * called, never held. Pair it with the page's `actions` to get a button that does something:
 *
 * ```ts
 * // { id: "map", actions: [{ label: "Centre on me", run: async (ctx) => {
 * //     const here = await ctx.caps.geo!.current();
 * //     await ctx.views.map("map").flyTo({ center: [here.lng, here.lat], zoom: 15 });
 * // } }], view: { type: "map", entity: "place", geo: "where" } }
 * ```
 */
export interface CtxViews {
  map(pageId: string): MapViewControl;
}

/**
 * The app's own folder (#252). Name a file by path (`"notes/a.md"`) or by a `file` field's value.
 * Reading a missing path throws; `null` means the bytes have not reached this device yet.
 */
export interface CtxFiles {
  /** All files, or those under `folder`. */
  list(folder?: string): Promise<FileInfo[]>;
  stat(file: string | FileRef): Promise<FileInfo | null>;
  text(file: string | FileRef): Promise<string | null>;
  json<T = unknown>(file: string | FileRef): Promise<T | null>;
  bytes(file: string | FileRef): Promise<Uint8Array | null>;
  /** For `<img>`, `<audio>`, `<video>`, a link. */
  url(file: string | FileRef): Promise<string | null>;
  /** Create or replace (keeps the id). */
  write(path: string, data: string | Uint8Array | Blob, opts?: { mime?: string }): Promise<FileInfo>;
  rename(file: string | FileRef, to: string): Promise<FileInfo>;
  remove(file: string | FileRef): Promise<void>;
  /** The person picks files; they land under `folder`. `[]` if they cancel. No permission needed. */
  import(opts?: { folder?: string; accept?: string; multiple?: boolean }): Promise<FileInfo[]>;
  /** Save a copy outside the app. */
  export(file: string | FileRef): Promise<void>;
}

/** The options `ctx.format.date` takes; no others. */
export interface FormatDateOptions {
  dateStyle?: "full" | "long" | "medium" | "short";
  timeStyle?: "short" | "medium";
  weekday?: "long" | "short";
  day?: "numeric" | "2-digit";
  month?: "long" | "short" | "numeric";
  year?: "numeric" | "2-digit";
  hour?: "numeric" | "2-digit";
  minute?: "2-digit";
}

export interface FormatNumberOptions {
  style?: "decimal" | "percent" | "unit";
  /** With `style: "unit"`: "kilogram", "kilometer-per-hour", "day". */
  unit?: string;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  signDisplay?: "auto" | "always" | "exceptZero";
}

/**
 * Formats for the person, the same in the sealed box. Only for text the app composes: return a Date
 * or a number where a view formats it (a `datetime` field, `AggregateRow.value`).
 */
export interface CtxFormat {
  /** The tag these format in: "pl-PL". */
  locale: string;
  date(d: Date | string | number, opts?: FormatDateOptions): string;
  number(n: number, opts?: FormatNumberOptions): string;
  /** Whole minor units: `money(4200, "EUR")` → "42,00 €". */
  money(minor: number, currency?: string): string;
  /** From `ctx.now()`: "in 3 days". */
  relative(d: Date | string | number, opts?: { unit?: "minute" | "hour" | "day" | "week" | "month" | "year"; numeric?: "auto" | "always" }): string;
  list(items: string[], opts?: { type?: "conjunction" | "disjunction" }): string;
}

/** Media helpers (docs/04). */
export interface CtxMedia {
  /** Keeps a picture or file. A photo is stored at 2048 px on its longest edge; `full: true` keeps the original. */
  put(bytes: Blob, opts?: { full?: boolean }): Promise<MediaRef>;
  url(ref: MediaRef): Promise<string>;
}

/**
 * The complete host API surface handed to app functions. See docs/04 for the design rules:
 * members are stable, minimal, composable, async-by-default for anything touching
 * storage/caps, and `now()` is fixed per evaluation pass for deterministic computed values.
 */
export interface Ctx {
  // ---- data (all reads return Resolved records) ----
  query(entity: string, spec?: QuerySpec): Promise<Resolved[]>;
  get(entity: string, id: Id): Promise<Resolved | null>;
  create(entity: string, data: Record<string, unknown>): Promise<Resolved>;
  patch(entity: string, id: Id, data: Record<string, unknown>): Promise<Resolved>;
  /** Add to a number: `patch(id, { n: record.n + 1 })` from two people at once loses a press; the CHANGE lets the store add them up. */
  increment(entity: string, id: Id, field: string, delta: number): Promise<Resolved>;
  /**
   * A text several people type into at once (a `text` field with `collaborative: true`): `edit` what
   * changed, so everyone's keystrokes merge; `runs` who typed what; an `anchor` that follows a character.
   */
  text(entity: string, id: Id, field: string): CtxText;
  /**
   * What this device may do with a record: `"reader"` look, `"writer"` change, `"admin"` also invite
   * others (the record's maker, or an admin of the app). For a record of an entity declared
   * `share: "record"` it is the record's own answer; for any other, the app's.
   */
  access(entity: string, id: Id): Promise<Access>;
  delete(entity: string, id: Id): Promise<void>;
  transaction<T>(fn: (tx: Ctx) => Promise<T>): Promise<T>;

  // ---- time (injected once per evaluation pass for determinism) ----
  now(): Date;
  today(): Date;

  // ---- identity (KA-18) ----
  /**
   * Who you are. **Always present**, including in a solo app that has never synced — so app code
   * never has to branch on whether identity or sync exists.
   */
  me: Person;
  /**
   * The space this app's data lives in, or `undefined` for a solo (local-only) app.
   *
   * Solo is a space with one member and no transport, so the honest reading of "everyone here" is
   * `ctx.space?.members ?? [ctx.me]`.
   */
  space?: Space;
  /**
   * Everyone a `member` field can name right now: the space's members (just you, solo) and the
   * guests nobody has claimed yet (`guest: true`). Use this for "everyone in the group" — a split,
   * a rota — rather than `ctx.space?.members ?? [ctx.me]`, which leaves the guests out. Fixed per pass.
   */
  people: readonly Person[];
  /** Add, rename and remove placeholder people (see `CtxGuests`). */
  guests: CtxGuests;

  /**
   * Runtime inputs: the values of the current page's filter chips (`FilterChip.param`) and the
   * route params it was navigated to with (`navigate(pageId, params)` / `onOpen.param`).
   *
   * Scoped PER PAGE. A chip chosen on one page is not visible to another page's `filter`, so a
   * selection that should follow the user across pages cannot live here. (`ctx.storage` persists
   * across pages but is async, so a synchronous `filter` cannot read it either.)
   */
  params: Readonly<Record<string, unknown>>;

  /**
   * The app-wide selected record, when the app declares a top-level `scope` (see `ScopeDef`):
   * `ctx.scope.trip` is the current trip as a `Resolved` record, or `undefined` while none is
   * chosen. Synchronous and fixed per evaluation pass, so a `filter` can read it directly:
   * `(e, ctx) => e.trip?.id === ctx.scope.trip?.id`. Always present; `{}` for an app with no scope.
   * Per device — which trip *you* are looking at is not shared state. Live: the record as it is
   * now — renamed, a guest added, by anyone — not as it was when picked; watchers re-run when it
   * changes. Deleted, nothing is selected.
   */
  scope: Readonly<Record<string, Resolved | undefined>>;

  // ---- the app's words and the person's formats (#302) ----
  /** The language the app's words are shown in: one of its `languages`. Fixed per pass. */
  locale: Language;
  /** Words for `ctx.locale`. With `vars`, an ICU message: `ctx.t({ en: "{n, plural, one {# plant} other {# plants}}", pl: "…" }, { n })`. */
  t(words: Words, vars?: Record<string, string | number | Date>): string;
  format: CtxFormat;

  // ---- app-scoped key/value storage ----
  storage: CtxStorage;

  // ---- native capabilities (may be denied/scoped for untrusted apps) ----
  caps: Caps;

  // ---- media helpers ----
  media: CtxMedia;

  // ---- the app's own folder (#252) ----
  files: CtxFiles;

  // ---- UI affordances provided by the shell ----
  ui: CtxUi;

  // ---- the views that are on screen (what `camera` cannot do, because it is read only at open) ----
  views: CtxViews;

  // ---- navigation (in view/action contexts) ----
  navigate(pageId: string, params?: Record<string, string>): void;

  // ---- diagnostics ----
  log(...args: unknown[]): void;
}

/** Re-export so consumers can name the value type without reaching into core. */
export type { Value, Geo };
