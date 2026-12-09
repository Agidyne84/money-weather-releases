# Session State (updated 2026-12-08)

Current released version: **v1.1.118** (desktop + mobile, synced).

## 1.1.110–1.1.116 highlights

- **Sync v2 Phase 2** (1.1.110): `shared/sync/crypto.ts` (AES-256-GCM blob format `MWS2|ver|deviceId|iv|ct`, PBKDF2 600k KEK, wrapDataKey/unwrapDataKey for vault join), `client/src/services/deviceKeystore.ts` (SecureStorage / Electron safeStorage via `secure:*` IPC / Preferences fallback), lock timeout 15min.
- **Desktop OneDrive connect** (1.1.111): loopback OAuth via `electron/main.js` temp `http://127.0.0.1` listener + `shell.openExternal`; `onedrive:` paths use Graph transport on both platforms (pull→`/api/sync/import-data`, push←`/api/sync/export-data`); PIN prompt removed from backup setup (securePassphrase `unlockPassphrase` self-heals the PIN wrap); CSP allows graph+login hosts.
- **File browser fixes** (1.1.112): `window.prompt` replaced with inline filename input (Electron has no prompt); invalid/empty picked files get distinct errors.
- **Graph download CSP** (1.1.113–114): `:/content` 302-redirects to `*.files.1drv.com`/`*.sharepoint.com` AND **`*.microsoftpersonalcontent.com`** (personal accounts) — all required in `connect-src`; uploads don't redirect (push worked, pull "Failed to fetch").
- **Invalid cloud file heal** (1.1.114): pulling a non-envelope file (the user's `cloud-backup.budgetbackup` was literally `{}`, 2 bytes) no longer crashes `Object.entries(undefined)` → "Cannot convert undefined or null to object" every 15s. `importMobileBackup` validates before touching `envelope.tables`; `performSync` catches invalid-file errors and pushes local data to overwrite the bad file.
- **SAF block** (1.1.115): `assertOneDriveSafPath` in `syncEngine.ts` refuses `content://com.microsoft.skydrive.*` and `treefile:`→OneDrive refs in `mobilePull`/`mobilePush` with an actionable error → Connect OneDrive.
- **Capacitor fetch-bridge `{}` ROOT CAUSE** (1.1.116): `CapacitorHttp.enabled: true` patches `window.fetch` on Android. `native-bridge.js convertBody` has **no ArrayBuffer branch** → `oneDriveUpload`'s `data.buffer.slice(...)` body fell through to `type:'json'` → `JSON.stringify(arrayBuffer)` → literal `"{}"` — every mobile Graph PUT uploaded 2 bytes (the actual `{}` writer all along; SAF block kept as defense). Uint8Array body is also unsafe — lossy `TextDecoder.decode` corrupts binary. **Fix: `body: new File([arrayBuffer], name, {type:'application/octet-stream'})`** → bridge `readFileAsBase64` → `dataType:'file'` → native `Base64.decode` → real bytes; identical under real fetch on desktop. Escape hatch `window.CapacitorWebFetch` = unpatched fetch (exists but subject to CORS — File body preferred). Refs: `native-bridge.js` convertBody ~line 67, `CapacitorHttpUrlConnection.setRequestBody` ~line 212.
- **Live Graph test technique**: decrypt `%APPDATA%/budget-app-electron/secure-store.json` — Chromium `v10` AES-256-GCM, key = `os_crypt.encrypted_key` in `Local State` (b64 → strip `DPAPI` → `ProtectedData.Unprotect` via PowerShell), blob = `v10`+12B nonce+ct+tag → Node `crypto.createDecipheriv`. Working script: `C:\Users\Raymond\AppData\Local\Temp\od-pull-test.js` (gitignored machine file). `ELECTRON_RUN_AS_NODE=1` is set globally — must unset to run electron.exe as an app.
- **Scroll preserve across auto-pull reload** (1.1.117): `stashScrollForReload()` in `ScrollRestoration.tsx` → sessionStorage, restored on remount (re-applied per frame while page data loads). Auto-pull still does full `window.location.reload()` — that's why Dashboard/etc. listen for `sync:pulled` only for prefs, not full data reloads.
- **Lock timeout unified** (1.1.118): Layout idle timer + native background re-lock were hardcoded 5 min; now share exported `LOCK_TIMEOUT_MINUTES` (15) from lockService, and activity refreshes `last_authenticated` (throttled 60s) so reloads mid-session don't re-lock.
- **Warnings service** (1.1.118): `services/warnings.ts`, suppression list in synced pref `suppressed_warnings` (JSON array); ids in `WARNING_IDS`. Forecast start-date-forward → move-to-History confirm uses it; `WarningSettings.tsx` card on Setup page re-enables all.
- **Dashboard layout system** (1.1.118): card registry (`CardId`/`DEFAULT_LAYOUT`/`CARD_TITLES`) rendered via ordered `CardLayout[]` with `hidden`/`half`; consecutive `half` cards pair into `md:grid-cols-2` rows. Persisted to synced prefs as `dashboard_layout_desktop`/`dashboard_layout_mobile` (platform picked via `Capacitor.isNativePlatform()`) so same-platform devices share a layout. Customize mode = greyed cards + ↑/↓ + width + show/hide. New `MonthCompareChart` (current month = line, prior months = 2D areas, x = day of month, anchored to `forecast_start_date`).
- **Category labels renamed** (1.1.118): visible "Parent"/"Child" → "Broad"/"Narrow" (Dashboard, Budget, CategoryManager, CategorySelector, BudgetVsActualWidget "Subcategory breakdown" → "Narrow category breakdown"). Internal state values stay 'parent'/'child'.

## What's in place

- **Auto-publish rule** (`.devin/rules/auto-publish.md`): after every completed task, bump patch version across `package.json`, `client/package.json`, `electron/package.json`, `client/android/app/build.gradle` (versionCode = major*10000+minor*100+patch), `mobile-version.json`; commit, push, then publish desktop (`npm run build:electron` → `publish-desktop.ps1`) then mobile (`publish-mobile.ps1`). GH token comes from `git credential fill` (Git Credential Manager OAuth token works for the release API).
- **Mobile OneDrive sync via Microsoft Graph** (`client/src/services/oneDriveProvider.ts`): PKCE OAuth (`prompt=select_account`), authority `common` (personal + work/school), refresh token in SecureStorage+Preferences, `onedrive:` path scheme routed through syncEngine's mobile file/pull/push paths. SAF remains for other providers.
- **Azure app registration**: client ID `ad5d849b-e20c-4d22-a862-2d34b36412b4`, redirect `moneyweather://oauth` (mobile/desktop platform), scope `Files.ReadWrite offline_access`.
- **In-app OneDrive file browser** in `CloudSyncSettings.tsx` (pick existing file anywhere, create new in any folder, quota display). SAF-picked OneDrive URIs (`com.microsoft.skydrive.*`) are blocked with a modal offering Connect OneDrive / pick different file.
- **ScrollRestoration.tsx**: per-history-entry scroll memory (POP restores, PUSH tops). Mobile scroll container tagged `data-scroll-container` in Layout.tsx.

## Known context

- SAF+OneDrive is fundamentally unreliable (writes cache locally, never upload; no ACTION_OPEN_DOCUMENT_TREE). Graph transport fixed mobile push/pull.
- Watch for: `quotaLimitReached` on push — browser shows "X GB free of Y GB" at root to confirm if the drive is actually full.
- Sync v2 design in `docs/SYNC_V2_DESIGN.md` — Phase 1 (change-log triggers + HLC in `shared/sync/`) shipped in 1.1.104. Remaining phases: crypto/keystore decoupling, merge engine, provider adapters behind one interface (Drive/Dropbox adapters still need OAuth registrations), delta polling.
- publish-mobile.ps1's internal `git push` throws a false NativeCommandError (stderr progress) — verify remote state with `git ls-remote`; it actually succeeds.

## New machine setup

Android Studio (SDK+JDK+adb), Node.js, VS Build Tools (C++ workload) + Python for node-gyp/sqlite3, Git for Windows. `client/android/local.properties` `sdk.dir` may need updating. Keystore (`client/android/app/money-weather-release.keystore` + `keystore.properties`) is gitignored — already carried over by folder copy; do not lose it.
