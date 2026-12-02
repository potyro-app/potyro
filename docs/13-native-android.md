---
title: Native Android
description: Running Potyro on an Android device through Capacitor: build, install, the device checklist.
status: current
order: 13
---

# 13 · Native Android (Capacitor) — run Potyro on a device

The Capacitor target wraps the **shell's web build** into a native Android app. Nothing about the app
code, the sealed box (the browser realm; QuickJS-WASM behind a flag), or the capability seam changes — the composition root just swaps
`WebCapabilities` for **`CapacitorCapabilities`** when it detects the native runtime
(`packages/native/src/index.ts` → `maybeCreateNativeCapabilities()`). The payoff is the one thing web
can't do: an **exact, offline reminder that fires with the app closed**.

**iOS** is the same target with a different shell: see [docs/27](27-ios.md) (handoff for the iOS
developer — build, signing, the WKWebView audit and its device checklist).

The generated `android/` project is **git-ignored** — it's reproduced deterministically from
`capacitor.config.ts` + the plugins, so you regenerate it rather than commit it.

## Prerequisites (already on this machine)

- **Android Studio:** wherever it is installed (`<android-studio>/bin/studio`)
- **Android SDK:** `~/Android`  → export it so the CLI can find it:
  ```bash
  export ANDROID_HOME="$HOME/Android"
  ```
- **Node ≥ 22** — the Capacitor 8 CLI refuses older Node. If your default is 18:
  ```bash
  nvm use 22   # or: nvm install 22
  ```

## First run (generate + open)

```bash
# 1. Build the web app the native shell will wrap. The native app is not served from the site, so
#    tell it which site is its own (packages/shell/src/site.ts): the sync relay, the free AI, the
#    request service and the links people send are all derived from it. Without it the app works
#    alone on the phone, and an app's AI says "Free AI isn't available yet".
VITE_POTYRO_SITE=https://potyro.app pnpm --filter @potyro/shell build:web

# 2. Generate the Android project (first time only) — also patches the manifest for exact alarms
cd packages/native
pnpm cap:add:android

# 3. Open it in Android Studio, then press Run ▶ with your device connected (USB debugging on)
pnpm cap:open
```

Android Studio uses its **bundled JDK**, so the Run button avoids any CLI Gradle/JDK setup. On first
launch it will Gradle-sync; then pick your device and Run.

## Iterating (after web changes)

```bash
VITE_POTYRO_SITE=https://potyro.app pnpm --filter @potyro/shell build:web      # rebuild web, for its site
pnpm --filter @potyro/native cap:sync      # copy dist → android + re-patch manifest
# then Run ▶ again in Android Studio (or `pnpm --filter @potyro/native cap:open`)
```

Shortcut for the whole loop: `VITE_POTYRO_SITE=https://potyro.app pnpm --filter @potyro/native android`
(build web → sync → open). The variable is read by the web build; leave it out only for a build
that is meant to know no site.

## What to test on the device

| Do | Expect |
|---|---|
| Open the app | Boots to **Recipes** (same UI as web) |
| Switch to **Plants** via the header dropdown → a plant's **Schedule** | Real Android **local notification** is scheduled (exact — `supportsExactScheduling=true`) |
| **Background or close the app**, wait for the due time | The reminder **fires with the app closed** — the deciding feature |
| Places → **+ New Place → Use my location** | Native **GPS** fills lat/lng (grant the permission prompt) |
| Add a photo field / capture | Native **camera** returns the image |
| Export an app | Writes the `.potyro.zip` into **Documents** via the native filesystem |
| From Files, **share** a `.md` (or several files) to Potyro | "Add this file to…" lists your apps; picking one opens its **Files** tab with the file in it (#254) |
| On a `.md` in Files, **Open with → Potyro** | The same question (ACTION_VIEW, read through the WebView from its `content://` address) |
| Share a `.potyro-app.zip` to Potyro | **Add an app** opens on the app's card |

The first schedule/GPS/camera call triggers the Android **permission prompt** — grant it. Exact alarms
use `USE_EXACT_ALARM` (Android 14+, no prompt) with `SCHEDULE_EXACT_ALARM` as the Android 12/13
fallback. They, the two **location** permissions and **CAMERA** are injected by
`scripts/patch-manifest.mjs` on every `cap:add`/`cap:sync`: a Capacitor plugin merges some of its
permissions and leaves the rest to the app, and without the location ones the geolocation plugin does
not ask the person — it refuses with "Missing the following permissions in AndroidManifest.xml", which
the geo field swallows, so "Use my location" silently does nothing. Found on a Pixel, 2026-09-16.

The same script puts Potyro in the share sheet and the "Open with" list: `SEND`/`SEND_MULTIPLE` for any
type (`@capgo/capacitor-share-target` copies each file into the app's cache) and `VIEW` on `content://`
and `file://` (`@capacitor/app` reports it as an opened URL). A manifest patched by an older build, with
the text-only filter, is upgraded in place. Not yet checked on a device (#254).

## The icon, the splash, the version and signing

Capacitor's template ships its own icon and a splash picture. `scripts/brand.mjs` — run with the
other patches on every `cap:add`/`cap:sync` — replaces them with Potyro's, built each time from the
design package (`packages/design/logo`, `tokens.css`), never from a picture kept beside the project:

- **Launcher icon**: the designer's dark symbol tile, the one the favicon wears. Adaptive
  (Android 8+): graphite background, the mark as foreground exactly where the designer put it in the
  circle tile, and a one-colour layer for Android 13's themed icons. The mark stays well inside the
  66dp circle no launcher mask cuts (the script refuses to write one that does not). Android 7 gets
  the square and the round tile as PNGs, rasterised at each of the five densities.
- **Splash**: the system one (Android 12+; `core-splashscreen`, already in the template, draws the
  same on older ones) — the launch theme's `windowSplashScreenBackground`, `…AnimatedIcon` and
  `postSplashScreenTheme`. Background `--bg` and the mark alone, graphite by day and white by night,
  then the app's theme with the same colour behind the WebView, which is the colour the shell paints
  first: no flash. `SplashHold` (`android-templates/`, called from MainActivity by
  `patch-android.mjs`) keeps the splash until the shell says its first real screen is there
  (`document.documentElement.dataset.potyroReady === "1"`, asked of the page every 100 ms once it
  has loaded), and five seconds at most. One limit: a shell that never sets the signal cannot be told
  from a slow one, so such a shell holds the splash the full five seconds on every start — the
  shell change that sets it (#48) goes in first. The status and navigation bars wear the same colour.
  `@capacitor/splash-screen` is not installed; nothing here needs it.
- **Potyro's own theme, not the phone's.** Potyro has its own light/dark choice, and an app can open
  in its own theme; Android draws the bar icons and the splash for the phone's. So the page says what
  it is showing — `android-templates/appearance.js`, run in the page after every load by the
  `PotyroAppearance` plugin, watching `data-theme` on `<html>` and the phone's theme, never polling —
  and the app draws the status and navigation bar icons for that (through Capacitor's own
  `SystemBars`, which puts the style back after a rotation), and colours the bars where Android
  still lets an app (before 15). Two things about Capacitor decide how the plugin is written. It
  listens for page loads from `handleOnStart`, not `load()`: plugins load inside the bridge's
  constructor and the builder then replaces the bridge's list of WebView listeners, so a listener
  added in `load()` is dropped without a word. And it draws again after every configuration change,
  because `SystemBars` then repaints the window from the activity's theme, which is the phone's.
  Each call the plugin receives is one line in the log (tag `PotyroAppearance`: what the page said,
  what was set), and the page script says once what it found when it started. The **splash** is drawn by the system before any app code runs, so
  nothing in the app can choose it at that moment: on Android 12+ the person's own choice for Potyro
  (the Look, read where the shell keeps it) is handed to the system
  (`UiModeManager.setApplicationNightMode`), which keeps it and uses it for the next start's splash;
  "the phone decides" hands it back. An app's own theme changes the bars and is never remembered. On
  Android 7–11 the splash follows the phone. The first start after the choice changed elsewhere (a
  restored backup, say) still shows the old splash once.
- **Reminders' status-bar icon** (`ic_stat_potyro`) is the same mark in one colour.

No browser and no image library is involved (`scripts/vector.mjs`, `scripts/png.mjs`), so it runs
wherever `cap sync` does; `test/brand.test.ts` holds the geometry and the files.

`scripts/release-gradle.mjs` copies `android-templates/potyro.gradle` beside the generated
`app/build.gradle` and applies it:

- **Version**: `versionName` is the root `package.json` version, `versionCode` that version as one
  number (major·10000 + minor·100 + patch, never below 1). The build's environment overrides both:
  `POTYRO_VERSION_NAME`, `POTYRO_VERSION_CODE`. Play wants a code higher than the last upload.
- **Signing**: a release is signed only when a keystore is named, and nothing about it is in the
  repository. Set `POTYRO_KEYSTORE`, `POTYRO_KEYSTORE_PASSWORD`, `POTYRO_KEY_ALIAS` and
  `POTYRO_KEY_PASSWORD`, or keep a properties file outside the repository
  (`~/.potyro/keystore.properties`, or the path in `POTYRO_KEYSTORE_PROPERTIES`) with `storeFile`,
  `storePassword`, `keyAlias`, `keyPassword`. With neither, the release still builds, unsigned, and
  says so.

From the command line, with Studio's own JDK:

```bash
cd packages/native/android
export JAVA_HOME=<android-studio>/jbr ANDROID_HOME=$HOME/Android/Sdk
./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
./gradlew bundleRelease      # app/build/outputs/bundle/release/app-release.aab — what Play takes
./gradlew assembleRelease    # app/build/outputs/apk/release/app-release(-unsigned).apk
```

## Build tools: pinned to what Android Studio here can open

`cap add android` writes whatever the installed Capacitor ships with — currently **AGP 8.13 / Gradle
8.14** — and a Studio older than that refuses to open the project at all:

> The project is using an incompatible version (AGP 8.13.0) of the Android Gradle plugin. Latest
> supported version is AGP 8.9.2

So `scripts/pin-gradle.mjs` runs beside the manifest patch on every `cap:add`/`cap:sync` and pins
**AGP 8.9.2 / Gradle 8.11.1**, plus `android.suppressUnsupportedCompileSdk` (AGP 8.9 predates
compileSdk 36 and stops the build over it; the warning is the honest state of things, the failure is
not). `android/` is generated and gitignored, which is why the pin is a script rather than a
committed file. Both scripts are idempotent.

On a newer Studio, take the template's own versions instead:

```
POTYRO_AGP=keep pnpm cap:sync                       # leave whatever Capacitor generated
POTYRO_AGP=8.13.0 POTYRO_GRADLE=8.14.3 pnpm cap:sync  # or pin somewhere else
```

## What has actually been checked on a device

2026-09-16, Pixel 10 / Android 17, debug build:

- **An exact reminder fires with the app closed** — the deciding native feature. A task due at 15:27,
  the app closed to the home screen, and the notification arrived at 15:27:02 with its title and body.
  Android held it as `RTC_WAKEUP … window=0 exactAllowReason=policy_permission`, which is the
  `USE_EXACT_ALARM` permission this script injects.
  **Force-stopping is not the test**: Android cancels a force-stopped app's alarms
  (`Reason=alarm_cancelled` in `dumpsys alarm`), so the first attempt "failed" for a reason that has
  nothing to do with the app. Close it the way a person does.
- **Location** reads a real position through `ctx.caps.geo` (after the manifest fix above).
- **The camera takes a real photo** — a 3000×4000 JPEG from the phone arrived in the form. This one
  needed a second fix: the adapter called the plugin's `requestPermissions()` with no argument, which
  checks EVERY alias it has, and the photos alias demands `READ_EXTERNAL_STORAGE` in the manifest. The
  call failed, the rejection travelled back through `ctx.caps.camera`, and the menu simply closed —
  tapping "Take a photo" did nothing at all. It now asks for the one alias the capture needs
  (`camera`, or `photos` when picking from the library), so no storage permission is declared:
  declaring one to take a photo would be asking for every photo on the phone.
- Still unchecked on a device: store builds.

2026-11-16, debug builds:

- **Pixel 10, Android 17, WebView 157**, this branch merged with the shell change that sets the
  first-screen signal: 12 cold starts, the splash held 530–690 ms each time and the log said the
  shell's signal ended it; Home followed with no blank gap, phone in light and in dark; "open in
  another tab" 0 times in 12. Found there: with Potyro light on a dark phone the bar icons were white
  on the white page and a dark splash gave way to a white Home — the reason for `PotyroAppearance`
  above. The first `PotyroAppearance` then did nothing on this phone: registered, never heard from
  (the dropped listener, above). **The corrected plugin has not been checked on the phone yet**; the
  four combinations, a themed app and the remembered splash are owed there, on Android 17.
- **Emulator, Android 15 (API 35), WebView 124, software rendering**, the corrected plugin, this
  branch merged with main, looked at in screenshots with the log beside them. With the listener in
  `load()`: no line from the page script or the plugin, and a light Home under a dark bar strip.
  Corrected: phone dark × Potyro light, phone dark × Potyro dark, phone light × Potyro dark, phone
  light × Potyro light, each after choosing it in Look and after a cold start — dark icons on the
  light page, light icons on the dark page, eight of eight. The next start's splash followed the
  remembered Look in both crossed cases (light splash on a dark phone, dark splash on a light one).
  "The phone decides" followed the phone again when its theme was switched with Potyro open. Found
  on the way: handing the Look to the system is itself a configuration change, and Capacitor's
  `SystemBars` answered it by painting the window dark behind dark icons — hence the redraw. An
  install over the earlier build with Potyro already light: one dark splash (the system had not been
  told yet), a correct Home, and a light splash from the second start. Not seen here: an app with
  its own theme, and Android 16/17's bars.
- **Emulator, Android 13, WebView 109, software rendering**, before the signal existed: the debug
  APK, the unsigned release APK and the release bundle build. The icon shows whole in the launcher's
  circle, in the light and the dark drawer; the themed icon and the other mask shapes were only
  rendered from the generated files. Dark splash and Home were seen. The hold then waited for "the
  root element has children" and ended on a blank page, which is why it waits for the shell's signal.
  About one start in four right after `am force-stop` said "Potyro is open in another tab", with or
  without the splash hold; not seen on the phone.
- `adb logcat -s PotyroSplash` says how long the splash was held and what ended it.
- Owed besides: a signed build, an upload to Play.

Useful while checking: `adb shell dumpsys alarm | grep -A3 app.potyro` for what is scheduled, and
`adb shell dumpsys notification --noredact | grep -B4 -A10 "<title>"` for what actually fired. The
WebView can be driven from a laptop over CDP — `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`,
then connect Playwright to `http://localhost:9222` — which is how the checks above were run. The
WebView pauses when the app is backgrounded, so keep the app in front while driving it.

## Local model on Android (the bonus test)

Once the app is on your device, open **New app → describe → On-device**. That runs **WebLLM** inside
Android's System WebView, which needs **WebGPU**. Recent Android WebView/Chrome builds have it — so a
local model may work with **no extra native code**.

- **If it generates:** you have on-device generation on Android already. 🎉
- **If it errors (no WebGPU):** that's the trigger for the next milestone — a **native model runtime**
  (Cactus or MediaPipe LLM Inference) exposed as another `ModelBackend`, bridged through a Capacitor
  plugin. We only build that if your WebView actually lacks WebGPU.

## Notes

- Everything above runs on **your** machine (the SDK/Studio live here). CI only builds/tests the web
  packages; it never compiles the Android project.
- **Potyro's own Java** lives in `packages/native/android-templates/` (android/ is generated):
  `scripts/patch-android.mjs` — run by `cap:add:android` and `cap:sync` — copies the
  `PotyroLocalSocket` plugin into MainActivity's package and registers it. It is plain `ws://` to the
  local network only (Home Assistant-style), for `ctx.caps.network.socket` (docs/28 §6): the WebView
  refuses ws:// from `https://localhost`. Nothing about cleartext is changed in the manifest or the
  network security config; the plugin checks every address a name resolves to is local and speaks the
  protocol itself. To try it on a phone: a trusted app with
  `await ctx.caps.network!.socket("ws://<a server on your network>:8123/api/websocket")` should get
  `{"type":"auth_required"…}` as its first message.
- **Voice input** (docs/29) is Potyro's own `PotyroSpeech` plugin
  (`android-templates/SpeechPlugin.java`, registered by `patch-android.mjs`): the on-device recognizer
  where Android 12+ has the language (`createOnDeviceSpeechRecognizer`), else the system recognizer
  with `EXTRA_PREFER_OFFLINE`. `patch-manifest.mjs` declares `RECORD_AUDIO` — for voice only, asked at
  runtime the first time something listens; the live camera still asks for video alone — and a
  `<queries>` entry for `android.speech.RecognitionService` (without it Android 11+ reports no
  recognizer). It compiled in `assembleDebug` on 2026-10-16; to try it on a phone, open the Studio,
  tap the microphone and speak: the strip should say "On this device" where the language model is
  installed (Settings → System → Languages → On-device speech recognition).
- `CapacitorCapabilities` is unit-tested against fake plugins (`packages/native/test`), so the adapter
  logic is verified without a device — the device run validates the *native* half.
