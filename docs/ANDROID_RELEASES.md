# Android Release & In-App Update Workflow

Iron Stats distributes signed Android Release APKs via GitHub Releases and supports one-tap in-app updates (with SHA-256 checksum verification, signing-certificate verification, and Android's native Package Installer).

## Why Consistent Release Signing Matters

Previously, CI built `assembleDebug`, which generated a random ephemeral `~/.android/debug.keystore` on every GitHub Actions runner. Android blocks in-place upgrades whenever the signing certificate changes, forcing an uninstall and reinstall on every update.

With a persistent release keystore stored in GitHub Secrets and strictly monotonic `versionCode` values derived from Semantic Versioning (`MAJOR * 1,000,000 + MINOR * 1,000 + PATCH`), every release installs directly over the previous version while preserving all app settings and local data.

> **One-time migration:** If your phone currently has an older debug-signed APK installed, uninstall it **once** and install your first release-signed APK (e.g. `v1.0.0`). Every release after that will update directly in-place from inside the app.

---

## One-Time Setup: Release Keystore & GitHub Secrets

Never commit `.jks`, `.keystore`, or `keystore.properties` files to git (all are gitignored). Store a backup of the keystore file in your password manager — if you lose it, future releases cannot update existing installs without reinstalling.

### 1. Generate a Release Keystore

Run locally (outside the repository, e.g. in `~/.android/`):

```bash
keytool -genkeypair -v \
  -keystore ~/.android/iron-stats-release.jks \
  -storetype PKCS12 \
  -keyalg RSA \
  -keysize 4096 \
  -validity 10000 \
  -alias iron-stats
```

### 2. Encode the Keystore to Base64

```bash
base64 -w 0 ~/.android/iron-stats-release.jks
```

### 3. Add GitHub Actions Repository Secrets

In GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add:

| Secret Name | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Single-line base64 output from step 2 |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password chosen in step 1 |
| `ANDROID_KEY_ALIAS` | `iron-stats` (or the alias you chose) |
| `ANDROID_KEY_PASSWORD` | Key password chosen in step 1 (same as keystore password for PKCS12) |

---

## Publishing a New Release

Pushing to `main` runs CI validation (`.github/workflows/ci.yml`: ESLint, Vitest, Vite build, Android Java compile) without publishing an APK.

To publish a new signed Android APK release, use either method:

### Option A: Push a SemVer Tag (Recommended)

```bash
git tag v1.0.1
git push origin v1.0.1
```

### Option B: Manual GitHub Actions Trigger

1. Go to **Actions → Build and Release Android APK → Run workflow**.
2. Enter the semantic version (e.g. `1.0.1`).
3. Click **Run workflow**.

The workflow automatically:
1. Computes `versionName` (`1.0.1`) and monotonic `versionCode` (`1000001`).
2. Runs frontend lint, unit tests, production build, and `npx cap sync android`.
3. Builds and signs `Iron-Stats-v1.0.1.apk` using your persistent release keystore and verifies it with `apksigner`.
4. Publishes the GitHub Release containing `Iron-Stats-v1.0.1.apk`, `Iron-Stats-v1.0.1.apk.sha256`, and `update.json`.

---

## How In-App Updates Work on Android

- **Automatic check on launch:** Throttled to once every 6 hours, silently checking `releases/latest/download/update.json` (with GitHub Releases API fallback) so it does not hit GitHub API rate limits.
- **Manual check:** Available anytime under **Settings → App → Check for Updates**.
- **Verified download & in-place install:** Downloads directly to the app's private cache directory (`cache/updates/`), verifies the SHA-256 digest, package ID, version code, and signing certificate match, requests Android's **"Install unknown apps"** permission once if needed, and launches Android's system Package Installer. Stale cached APKs are automatically deleted after updating.

---

## Optional: Local Signed Release Builds

Create a gitignored `frontend/android/keystore.properties` file:

```properties
storeFile=/home/youruser/.android/iron-stats-release.jks
storePassword=YOUR_STORE_PASSWORD
keyAlias=iron-stats
keyPassword=YOUR_KEY_PASSWORD
```

Then run:

```bash
cd frontend
APP_VERSION_NAME=1.0.1 npm run build
npx cap sync android
cd android
APP_VERSION_NAME=1.0.1 ./gradlew assembleRelease
```
