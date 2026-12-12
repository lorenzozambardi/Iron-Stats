package com.algorithmic.bodybuilding;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String DEFAULT_GITHUB_REPO = "lorenzozambardi/Iron-Stats";
    private static final String UPDATES_SUBDIR = "updates";
    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int READ_TIMEOUT_MS = 30_000;
    private static final int MAX_REDIRECTS = 10;
    private static final int MAX_JSON_BYTES = 1_048_576; // 1 MB safety cap
    private static final long PROGRESS_EMIT_INTERVAL_MS = 100L;

    private static final Pattern REPO_PATTERN = Pattern.compile("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$");
    private static final Pattern SEMVER_PATTERN = Pattern.compile("^v?(\\d+)\\.(\\d+)\\.(\\d+)(?:[-+].*)?$");
    private static final Pattern SHA256_PATTERN = Pattern.compile("^[0-9a-fA-F]{64}$");

    private final ExecutorService executor = Executors.newFixedThreadPool(2);
    private final AtomicBoolean isDownloading = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private final AtomicReference<HttpURLConnection> activeConnection = new AtomicReference<>(null);
    private volatile File pendingInstallApk = null;

    @Override
    public void load() {
        super.load();
        executor.execute(this::cleanupStaleCachedApks);
    }

    @Override
    protected void handleOnDestroy() {
        cancelRequested.set(true);
        HttpURLConnection conn = activeConnection.getAndSet(null);
        if (conn != null) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
                // Ignore disconnect errors on teardown
            }
        }
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    // ── Public Plugin Methods ─────────────────────────────────────────────────

    @PluginMethod
    public void getAppInfo(PluginCall call) {
        try {
            PackageInfo info = getInstalledPackageInfo(getContext(), false);
            JSObject ret = new JSObject();
            ret.put("packageName", getContext().getPackageName());
            ret.put("versionName", info.versionName != null ? info.versionName : "1.0.0");
            ret.put("versionCode", PackageInfoCompat.getLongVersionCode(info));
            ret.put("canInstallPackages", canRequestPackageInstalls());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to read app info: " + e.getMessage(), "APP_INFO_ERROR", e);
        }
    }

    @PluginMethod
    public void checkForUpdate(PluginCall call) {
        String rawRepo = call.getString("repo", DEFAULT_GITHUB_REPO);
        final String repo = (rawRepo != null && !rawRepo.trim().isEmpty()) ? rawRepo.trim() : DEFAULT_GITHUB_REPO;
        if (!REPO_PATTERN.matcher(repo).matches()) {
            call.reject("Invalid GitHub repository format.", "INVALID_REPO");
            return;
        }

        executor.execute(() -> {
            try {
                PackageInfo installed = getInstalledPackageInfo(getContext(), false);
                String currentVersionName = installed.versionName != null ? installed.versionName : "1.0.0";
                long currentVersionCode = PackageInfoCompat.getLongVersionCode(installed);
                String userAgent = "IronStats-Android/" + currentVersionName;

                JSObject result = fetchManifestRelease(repo, currentVersionName, currentVersionCode, userAgent);
                if (result == null) {
                    result = fetchGitHubApiRelease(repo, currentVersionName, currentVersionCode, userAgent);
                }

                if (result == null) {
                    JSObject empty = new JSObject();
                    empty.put("currentVersionName", currentVersionName);
                    empty.put("currentVersionCode", currentVersionCode);
                    empty.put("updateAvailable", false);
                    empty.put("noReleases", true);
                    call.resolve(empty);
                    return;
                }

                call.resolve(result);
            } catch (Exception e) {
                call.reject("Update check failed: " + e.getMessage(), "CHECK_FAILED", e);
            }
        });
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String apkUrl = call.getString("apkUrl");
        String rawFileName = call.getString("apkFileName", "Iron-Stats-update.apk");
        String expectedSha256 = call.getString("sha256", "");
        Long expectedSize = call.getLong("sizeBytes");
        Long expectedVersionCode = call.getLong("expectedVersionCode");

        if (apkUrl == null || !isAllowedHttpsUrl(apkUrl)) {
            call.reject("Invalid or untrusted APK download URL.", "INVALID_URL");
            return;
        }

        final String normalizedSha256 = expectedSha256 != null ? expectedSha256.trim().toLowerCase(Locale.US) : "";
        if (!normalizedSha256.isEmpty() && !SHA256_PATTERN.matcher(normalizedSha256).matches()) {
            call.reject("Invalid SHA-256 checksum format.", "INVALID_CHECKSUM");
            return;
        }

        if (!isDownloading.compareAndSet(false, true)) {
            call.reject("An update download is already in progress.", "DOWNLOAD_IN_PROGRESS");
            return;
        }
        cancelRequested.set(false);

        final String safeFileName = sanitizeApkFileName(rawFileName);

        executor.execute(() -> {
            File partFile = null;
            try {
                File updatesDir = getUpdatesDir();
                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    throw new IOException("Could not create update cache directory.");
                }

                File targetApk = new File(updatesDir, safeFileName);
                ensureChildOf(updatesDir, targetApk);

                boolean reusedCache = false;
                if (targetApk.exists() && targetApk.isFile() && targetApk.length() > 0) {
                    boolean shaMatches = normalizedSha256.isEmpty()
                        || normalizedSha256.equals(computeFileSha256(targetApk));
                    boolean sizeMatches = expectedSize == null || expectedSize <= 0
                        || targetApk.length() == expectedSize;
                    if (shaMatches && sizeMatches) {
                        reusedCache = true;
                    } else {
                        //noinspection ResultOfMethodCallIgnored
                        targetApk.delete();
                    }
                }

                if (!reusedCache) {
                    cleanupAllCachedFilesExcept(updatesDir, null);
                    partFile = new File(updatesDir, safeFileName + ".part");
                    ensureChildOf(updatesDir, partFile);

                    emitProgress("downloading", 0, expectedSize != null ? expectedSize : -1L, 0);
                    String actualSha256 = downloadFileWithSha256(apkUrl, partFile, expectedSize != null ? expectedSize : -1L);

                    if (cancelRequested.get()) {
                        deleteQuietly(partFile);
                        emitProgress("cancelled", 0, expectedSize != null ? expectedSize : -1L, 0);
                        call.reject("Update download was cancelled.", "CANCELLED");
                        return;
                    }

                    emitProgress("verifying", partFile.length(), partFile.length(), 100);

                    if (!normalizedSha256.isEmpty() && !normalizedSha256.equals(actualSha256)) {
                        deleteQuietly(partFile);
                        call.reject(
                            "Downloaded APK failed SHA-256 integrity verification.",
                            "CHECKSUM_MISMATCH"
                        );
                        return;
                    }

                    if (expectedSize != null && expectedSize > 0 && partFile.length() != expectedSize) {
                        deleteQuietly(partFile);
                        call.reject(
                            "Downloaded APK size does not match release metadata.",
                            "SIZE_MISMATCH"
                        );
                        return;
                    }

                    if (targetApk.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        targetApk.delete();
                    }
                    if (!partFile.renameTo(targetApk)) {
                        deleteQuietly(partFile);
                        throw new IOException("Failed to finalize downloaded APK.");
                    }
                    partFile = null;
                } else {
                    emitProgress("verifying", targetApk.length(), targetApk.length(), 100);
                }

                // Validate APK package ID, versionCode, and signing certificate compatibility
                String compatErrorCode = validateApkCompatibility(targetApk, expectedVersionCode);
                if (compatErrorCode != null) {
                    deleteQuietly(targetApk);
                    if ("SIGNATURE_MISMATCH".equals(compatErrorCode)) {
                        call.reject(
                            "This update is signed with a different key than your currently installed build. " +
                            "If you are upgrading from an older debug APK, uninstall once and install the new release APK from GitHub; " +
                            "all future releases will update in-place.",
                            "SIGNATURE_MISMATCH"
                        );
                    } else if ("DOWNGRADE_BLOCKED".equals(compatErrorCode)) {
                        call.reject(
                            "The downloaded APK is older than the currently installed version.",
                            "DOWNGRADE_BLOCKED"
                        );
                    } else if ("PACKAGE_MISMATCH".equals(compatErrorCode)) {
                        call.reject(
                            "The downloaded APK belongs to a different Android package.",
                            "PACKAGE_MISMATCH"
                        );
                    } else {
                        call.reject(
                            "The downloaded file is not a valid Android APK.",
                            "INVALID_APK"
                        );
                    }
                    return;
                }

                // Trigger permission flow or installer on the UI thread
                final File verifiedApk = targetApk;
                final boolean usedCache = reusedCache;
                if (getActivity() == null) {
                    call.reject("Activity unavailable to launch installer.", "NO_ACTIVITY");
                    return;
                }

                getActivity().runOnUiThread(() -> {
                    try {
                        if (!canRequestPackageInstalls()) {
                            pendingInstallApk = verifiedApk;
                            emitProgress("permission_required", verifiedApk.length(), verifiedApk.length(), 100);
                            Intent settingsIntent = new Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + getContext().getPackageName())
                            );
                            startActivityForResult(call, settingsIntent, "handleInstallPermissionResult");
                            return;
                        }

                        emitProgress("installing", verifiedApk.length(), verifiedApk.length(), 100);
                        launchApkInstaller(verifiedApk);
                        JSObject ret = new JSObject();
                        ret.put("launched", true);
                        ret.put("permissionGranted", true);
                        ret.put("reusedCache", usedCache);
                        call.resolve(ret);
                    } catch (Exception e) {
                        call.reject("Could not launch Android installer: " + e.getMessage(), "INSTALL_LAUNCH_FAILED", e);
                    }
                });
            } catch (DownloadCancelledException e) {
                deleteQuietly(partFile);
                emitProgress("cancelled", 0, expectedSize != null ? expectedSize : -1L, 0);
                call.reject("Update download was cancelled.", "CANCELLED");
            } catch (Exception e) {
                deleteQuietly(partFile);
                emitProgress("error", 0, expectedSize != null ? expectedSize : -1L, 0);
                call.reject("Failed to download update: " + e.getMessage(), "DOWNLOAD_FAILED", e);
            } finally {
                isDownloading.set(false);
                activeConnection.set(null);
            }
        });
    }

    @ActivityCallback
    private void handleInstallPermissionResult(PluginCall call, ActivityResult result) {
        File apkFile = pendingInstallApk;
        pendingInstallApk = null;
        if (call == null) return;

        if (!canRequestPackageInstalls()) {
            call.reject(
                "Allow 'Install unknown apps' for Iron Stats to install updates directly.",
                "PERMISSION_DENIED"
            );
            return;
        }

        if (apkFile == null || !apkFile.exists()) {
            call.reject("Downloaded update APK is no longer available. Please retry.", "APK_MISSING");
            return;
        }

        try {
            emitProgress("installing", apkFile.length(), apkFile.length(), 100);
            launchApkInstaller(apkFile);
            JSObject ret = new JSObject();
            ret.put("launched", true);
            ret.put("permissionGranted", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not launch Android installer: " + e.getMessage(), "INSTALL_LAUNCH_FAILED", e);
        }
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelRequested.set(true);
        HttpURLConnection conn = activeConnection.getAndSet(null);
        if (conn != null) {
            Thread disconnectThread = new Thread(() -> {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {
                    // Ignore disconnect errors
                }
            }, "app-updater-cancel");
            disconnectThread.setDaemon(true);
            disconnectThread.start();
        }
        JSObject ret = new JSObject();
        ret.put("cancelled", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !isAllowedHttpsUrl(url)) {
            call.reject("Invalid or untrusted URL.", "INVALID_URL");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to open URL: " + e.getMessage(), "OPEN_URL_FAILED", e);
        }
    }

    // ── Release Metadata Fetching ─────────────────────────────────────────────

    private JSObject fetchManifestRelease(
        String repo,
        String currentVersionName,
        long currentVersionCode,
        String userAgent
    ) {
        String manifestUrl = "https://github.com/" + repo + "/releases/latest/download/update.json";
        HttpURLConnection conn = null;
        try {
            conn = openValidatedConnection(manifestUrl, userAgent, null);
            int status = conn.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                return null;
            }
            String body = readTextBounded(conn.getInputStream(), MAX_JSON_BYTES);
            JSONObject json = new JSONObject(body);

            String latestVersionName = stripLeadingV(json.optString("versionName", ""));
            long latestVersionCode = json.optLong("versionCode", -1L);
            if (latestVersionCode <= 0 && !latestVersionName.isEmpty()) {
                latestVersionCode = semverToVersionCode(latestVersionName);
            }
            String tagName = json.optString("tagName", latestVersionName.isEmpty() ? "" : "v" + latestVersionName);
            String releaseName = json.optString("releaseName", tagName);
            String notes = json.optString("notes", json.optString("releaseNotes", ""));
            String publishedAt = json.optString("publishedAt", "");
            String releaseUrl = json.optString("releaseUrl", "https://github.com/" + repo + "/releases/latest");
            String apkUrl = json.optString("apkUrl", "");
            String apkFileName = json.optString("apkFileName", "Iron-Stats.apk");
            String sha256 = json.optString("sha256", "").trim().toLowerCase(Locale.US);
            long sizeBytes = json.optLong("sizeBytes", -1L);

            if (apkUrl.isEmpty() || !isAllowedHttpsUrl(apkUrl)) {
                return null;
            }

            boolean updateAvailable = isNewerVersion(
                currentVersionName,
                currentVersionCode,
                latestVersionName,
                latestVersionCode
            );

            return buildReleasePayload(
                currentVersionName,
                currentVersionCode,
                latestVersionName,
                latestVersionCode,
                tagName,
                releaseName,
                notes,
                publishedAt,
                releaseUrl,
                apkUrl,
                apkFileName,
                sha256,
                sizeBytes,
                updateAvailable,
                "manifest"
            );
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private JSObject fetchGitHubApiRelease(
        String repo,
        String currentVersionName,
        long currentVersionCode,
        String userAgent
    ) throws IOException {
        String apiUrl = "https://api.github.com/repos/" + repo + "/releases/latest";
        HttpURLConnection conn = null;
        try {
            conn = openValidatedConnection(apiUrl, userAgent, "application/vnd.github+json");
            int status = conn.getResponseCode();
            if (status == HttpURLConnection.HTTP_NOT_FOUND) {
                return null;
            }
            if (status == 403 || status == 429) {
                throw new IOException("GitHub API rate limit reached. Try again later.");
            }
            if (status != HttpURLConnection.HTTP_OK) {
                throw new IOException("GitHub returned HTTP " + status);
            }

            String body = readTextBounded(conn.getInputStream(), MAX_JSON_BYTES);
            JSONObject release = new JSONObject(body);

            String tagName = release.optString("tag_name", "");
            String releaseName = release.optString("name", tagName);
            String notes = release.optString("body", "");
            String publishedAt = release.optString("published_at", "");
            String releaseUrl = release.optString("html_url", "https://github.com/" + repo + "/releases/latest");

            JSONArray assets = release.optJSONArray("assets");
            JSONObject apkAsset = findApkAsset(assets);
            if (apkAsset == null) {
                return null;
            }

            String apkUrl = apkAsset.optString("browser_download_url", "");
            if (!isAllowedHttpsUrl(apkUrl)) {
                return null;
            }
            String apkFileName = apkAsset.optString("name", "Iron-Stats.apk");
            long sizeBytes = apkAsset.optLong("size", -1L);
            String rawDigest = apkAsset.optString("digest", "");
            String sha256 = rawDigest.startsWith("sha256:")
                ? rawDigest.substring("sha256:".length()).trim().toLowerCase(Locale.US)
                : "";
            if (!SHA256_PATTERN.matcher(sha256).matches()) {
                sha256 = "";
            }

            long latestVersionCode = semverToVersionCode(tagName);
            String latestVersionName = latestVersionCode > 0 ? stripLeadingV(tagName) : tagName;

            boolean updateAvailable = isNewerVersion(
                currentVersionName,
                currentVersionCode,
                latestVersionName,
                latestVersionCode
            );

            return buildReleasePayload(
                currentVersionName,
                currentVersionCode,
                latestVersionName,
                latestVersionCode,
                tagName,
                releaseName,
                notes,
                publishedAt,
                releaseUrl,
                apkUrl,
                apkFileName,
                sha256,
                sizeBytes,
                updateAvailable,
                "github-api"
            );
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("Could not parse GitHub release metadata: " + e.getMessage(), e);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private JSONObject findApkAsset(JSONArray assets) {
        if (assets == null) return null;
        JSONObject fallbackApk = null;
        for (int i = 0; i < assets.length(); i++) {
            JSONObject asset = assets.optJSONObject(i);
            if (asset == null) continue;
            String name = asset.optString("name", "");
            if (name.toLowerCase(Locale.US).endsWith(".apk")) {
                if (name.toLowerCase(Locale.US).contains("iron-stats")) {
                    return asset;
                }
                if (fallbackApk == null) {
                    fallbackApk = asset;
                }
            }
        }
        return fallbackApk;
    }

    private JSObject buildReleasePayload(
        String currentVersionName,
        long currentVersionCode,
        String latestVersionName,
        long latestVersionCode,
        String tagName,
        String releaseName,
        String notes,
        String publishedAt,
        String releaseUrl,
        String apkUrl,
        String apkFileName,
        String sha256,
        long sizeBytes,
        boolean updateAvailable,
        String source
    ) {
        JSObject ret = new JSObject();
        ret.put("currentVersionName", currentVersionName);
        ret.put("currentVersionCode", currentVersionCode);
        ret.put("latestVersionName", latestVersionName);
        ret.put("latestVersionCode", latestVersionCode);
        ret.put("tagName", tagName);
        ret.put("releaseName", releaseName);
        ret.put("releaseNotes", notes);
        ret.put("publishedAt", publishedAt);
        ret.put("releaseUrl", releaseUrl);
        ret.put("apkUrl", apkUrl);
        ret.put("apkFileName", apkFileName);
        ret.put("sha256", sha256);
        ret.put("sizeBytes", sizeBytes);
        ret.put("updateAvailable", updateAvailable);
        ret.put("source", source);
        return ret;
    }

    // ── Download & Verification Helpers ───────────────────────────────────────

    private String downloadFileWithSha256(String apkUrl, File destFile, long hintSizeBytes) throws Exception {
        PackageInfo installed = getInstalledPackageInfo(getContext(), false);
        String userAgent = "IronStats-Android/" + (installed.versionName != null ? installed.versionName : "1.0.0");

        HttpURLConnection conn = openValidatedConnection(apkUrl, userAgent, null);
        activeConnection.set(conn);
        try {
            int status = conn.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                throw new IOException("APK download failed with HTTP " + status);
            }

            long contentLength = conn.getContentLengthLong();
            long totalBytes = contentLength > 0 ? contentLength : hintSizeBytes;

            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long downloaded = 0L;
            long lastEmitMs = 0L;
            int lastPercent = -1;

            try (
                InputStream is = new BufferedInputStream(conn.getInputStream(), 16_384);
                FileOutputStream fos = new FileOutputStream(destFile)
            ) {
                byte[] buffer = new byte[16_384];
                int read;
                while ((read = is.read(buffer)) != -1) {
                    if (cancelRequested.get()) {
                        throw new DownloadCancelledException();
                    }
                    fos.write(buffer, 0, read);
                    digest.update(buffer, 0, read);
                    downloaded += read;

                    long now = System.currentTimeMillis();
                    int percent = totalBytes > 0
                        ? (int) Math.min(100L, (downloaded * 100L) / totalBytes)
                        : -1;
                    if (now - lastEmitMs >= PROGRESS_EMIT_INTERVAL_MS || (percent >= 0 && percent != lastPercent && percent == 100)) {
                        emitProgress("downloading", downloaded, totalBytes, Math.max(0, percent));
                        lastEmitMs = now;
                        lastPercent = percent;
                    }
                }
                fos.flush();
            }

            if (cancelRequested.get()) {
                throw new DownloadCancelledException();
            }

            return bytesToHex(digest.digest());
        } finally {
            activeConnection.compareAndSet(conn, null);
            conn.disconnect();
        }
    }

    private String validateApkCompatibility(File apkFile, Long expectedVersionCode) {
        try {
            Context context = getContext();
            PackageInfo archiveInfo = getArchivePackageInfo(context, apkFile.getAbsolutePath());
            if (archiveInfo == null || archiveInfo.packageName == null) {
                return "INVALID_APK";
            }

            if (!context.getPackageName().equals(archiveInfo.packageName)) {
                return "PACKAGE_MISMATCH";
            }

            PackageInfo installedInfo = getInstalledPackageInfo(context, true);
            long installedCode = PackageInfoCompat.getLongVersionCode(installedInfo);
            long archiveCode = PackageInfoCompat.getLongVersionCode(archiveInfo);

            if (archiveCode < installedCode) {
                return "DOWNGRADE_BLOCKED";
            }
            if (expectedVersionCode != null && expectedVersionCode > 0 && archiveCode < expectedVersionCode) {
                return "INVALID_APK";
            }

            Set<String> installedCerts = extractCertSha256Set(installedInfo);
            Set<String> archiveCerts = extractCertSha256Set(archiveInfo);
            if (!installedCerts.isEmpty() && !archiveCerts.isEmpty()) {
                boolean hasOverlap = false;
                for (String digest : archiveCerts) {
                    if (installedCerts.contains(digest)) {
                        hasOverlap = true;
                        break;
                    }
                }
                if (!hasOverlap) {
                    return "SIGNATURE_MISMATCH";
                }
            }

            return null;
        } catch (Exception e) {
            return "INVALID_APK";
        }
    }

    private void launchApkInstaller(File apkFile) {
        Context context = getContext();
        Uri apkUri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            apkFile
        );

        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
    }

    private boolean canRequestPackageInstalls() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return true;
        }
        return getContext().getPackageManager().canRequestPackageInstalls();
    }

    // ── Package & Signature Inspection ────────────────────────────────────────

    @SuppressWarnings("deprecation")
    private PackageInfo getInstalledPackageInfo(Context context, boolean includeSignatures) throws PackageManager.NameNotFoundException {
        PackageManager pm = context.getPackageManager();
        String pkg = context.getPackageName();
        if (!includeSignatures) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                return pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0));
            }
            return pm.getPackageInfo(pkg, 0);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES));
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
        }
        return pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
    }

    @SuppressWarnings("deprecation")
    private PackageInfo getArchivePackageInfo(Context context, String apkPath) {
        PackageManager pm = context.getPackageManager();
        PackageInfo info;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            info = pm.getPackageArchiveInfo(
                apkPath,
                PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES)
            );
            if (info == null) {
                info = pm.getPackageArchiveInfo(apkPath, PackageManager.PackageInfoFlags.of(0));
            }
            return info;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info = pm.getPackageArchiveInfo(apkPath, PackageManager.GET_SIGNING_CERTIFICATES);
            if (info == null || info.signingInfo == null) {
                PackageInfo legacy = pm.getPackageArchiveInfo(apkPath, PackageManager.GET_SIGNATURES);
                if (legacy != null) return legacy;
            }
            return info;
        }
        return pm.getPackageArchiveInfo(apkPath, PackageManager.GET_SIGNATURES);
    }

    @SuppressWarnings("deprecation")
    private Set<String> extractCertSha256Set(PackageInfo info) {
        Set<String> certs = new HashSet<>();
        if (info == null) return certs;
        Signature[] sigs = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
            SigningInfo signingInfo = info.signingInfo;
            sigs = signingInfo.hasMultipleSigners()
                ? signingInfo.getApkContentsSigners()
                : signingInfo.getSigningCertificateHistory();
        }
        if ((sigs == null || sigs.length == 0) && info.signatures != null) {
            sigs = info.signatures;
        }
        if (sigs == null) return certs;
        for (Signature sig : sigs) {
            if (sig == null) continue;
            try {
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                certs.add(bytesToHex(md.digest(sig.toByteArray())));
            } catch (Exception ignored) {
                // Skip invalid cert entries
            }
        }
        return certs;
    }

    // ── Network & Utility Helpers ─────────────────────────────────────────────

    private HttpURLConnection openValidatedConnection(
        String initialUrl,
        String userAgent,
        String acceptHeader
    ) throws IOException {
        String currentUrl = initialUrl;
        for (int redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
            if (!isAllowedHttpsUrl(currentUrl)) {
                throw new IOException("Blocked redirect or request to untrusted host.");
            }
            URL parsed = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) parsed.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", userAgent);
            conn.setRequestProperty("Cache-Control", "no-cache");
            if (acceptHeader != null && "api.github.com".equalsIgnoreCase(parsed.getHost())) {
                conn.setRequestProperty("Accept", acceptHeader);
            }

            int status = conn.getResponseCode();
            if (
                status == HttpURLConnection.HTTP_MOVED_PERM ||
                status == HttpURLConnection.HTTP_MOVED_TEMP ||
                status == HttpURLConnection.HTTP_SEE_OTHER ||
                status == 307 ||
                status == 308
            ) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new IOException("Redirect response missing Location header.");
                }
                currentUrl = new URL(parsed, location).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("Too many HTTP redirects.");
    }

    private boolean isAllowedHttpsUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            URL url = new URL(rawUrl.trim());
            if (!"https".equalsIgnoreCase(url.getProtocol())) return false;
            String host = url.getHost();
            if (host == null || host.isEmpty()) return false;
            String lower = host.toLowerCase(Locale.US);
            return lower.equals("github.com")
                || lower.equals("api.github.com")
                || lower.equals("githubusercontent.com")
                || lower.endsWith(".githubusercontent.com");
        } catch (Exception e) {
            return false;
        }
    }

    private String readTextBounded(InputStream is, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int total = 0;
        int n;
        try (InputStream stream = is) {
            while ((n = stream.read(buf)) != -1) {
                total += n;
                if (total > maxBytes) {
                    throw new IOException("Response body exceeded size limit.");
                }
                out.write(buf, 0, n);
            }
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private boolean isNewerVersion(
        String currentVersionName,
        long currentVersionCode,
        String latestVersionName,
        long latestVersionCode
    ) {
        if (latestVersionCode > 0 && currentVersionCode > 0) {
            return latestVersionCode > currentVersionCode;
        }
        int[] currentSemver = parseSemver(currentVersionName);
        int[] latestSemver = parseSemver(latestVersionName);
        if (currentSemver != null && latestSemver != null) {
            for (int i = 0; i < 3; i++) {
                if (latestSemver[i] != currentSemver[i]) {
                    return latestSemver[i] > currentSemver[i];
                }
            }
            return false;
        }
        return false;
    }

    private int[] parseSemver(String raw) {
        if (raw == null) return null;
        Matcher m = SEMVER_PATTERN.matcher(raw.trim());
        if (!m.matches()) return null;
        try {
            return new int[] {
                Integer.parseInt(m.group(1)),
                Integer.parseInt(m.group(2)),
                Integer.parseInt(m.group(3))
            };
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private long semverToVersionCode(String raw) {
        int[] parts = parseSemver(raw);
        if (parts == null) return -1L;
        if (parts[0] >= 2147 || parts[1] >= 1000 || parts[2] >= 1000) return -1L;
        return parts[0] * 1_000_000L + parts[1] * 1_000L + parts[2];
    }

    private String stripLeadingV(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.startsWith("v") || trimmed.startsWith("V")) {
            return trimmed.substring(1);
        }
        return trimmed;
    }

    private String sanitizeApkFileName(String raw) {
        String base = raw != null ? new File(raw).getName() : "Iron-Stats-update.apk";
        String cleaned = base.replaceAll("[^A-Za-z0-9._-]", "_");
        if (cleaned.isEmpty() || cleaned.startsWith(".")) {
            cleaned = "Iron-Stats-update.apk";
        }
        if (!cleaned.toLowerCase(Locale.US).endsWith(".apk")) {
            cleaned = cleaned + ".apk";
        }
        return cleaned;
    }

    private File getUpdatesDir() {
        return new File(getContext().getCacheDir(), UPDATES_SUBDIR);
    }

    private void ensureChildOf(File parent, File child) throws IOException {
        String parentPath = parent.getCanonicalPath() + File.separator;
        String childPath = child.getCanonicalPath();
        if (!childPath.startsWith(parentPath)) {
            throw new IOException("Resolved path escapes update cache directory.");
        }
    }

    private void cleanupStaleCachedApks() {
        try {
            File updatesDir = getUpdatesDir();
            if (!updatesDir.exists() || !updatesDir.isDirectory()) return;
            PackageInfo installed = getInstalledPackageInfo(getContext(), false);
            long installedCode = PackageInfoCompat.getLongVersionCode(installed);
            File[] files = updatesDir.listFiles();
            if (files == null) return;
            for (File f : files) {
                if (!f.isFile()) continue;
                String name = f.getName().toLowerCase(Locale.US);
                if (name.endsWith(".part")) {
                    deleteQuietly(f);
                    continue;
                }
                if (name.endsWith(".apk")) {
                    PackageInfo archive = getArchivePackageInfo(getContext(), f.getAbsolutePath());
                    if (archive == null || PackageInfoCompat.getLongVersionCode(archive) <= installedCode) {
                        deleteQuietly(f);
                    }
                }
            }
        } catch (Exception ignored) {
            // Non-fatal cleanup
        }
    }

    private void cleanupAllCachedFilesExcept(File updatesDir, String keepName) {
        File[] files = updatesDir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (f.isFile() && (keepName == null || !keepName.equals(f.getName()))) {
                deleteQuietly(f);
            }
        }
    }

    private String computeFileSha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[16_384];
        try (InputStream is = new FileInputStream(file)) {
            int n;
            while ((n = is.read(buf)) != -1) {
                digest.update(buf, 0, n);
            }
        }
        return bytesToHex(digest.digest());
    }

    private String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b));
        }
        return sb.toString();
    }

    private void deleteQuietly(File file) {
        if (file != null && file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    private void emitProgress(String stage, long bytesDownloaded, long totalBytes, int percent) {
        JSObject payload = new JSObject();
        payload.put("stage", stage);
        payload.put("bytesDownloaded", bytesDownloaded);
        payload.put("totalBytes", totalBytes);
        payload.put("percent", percent);
        notifyListeners("updateProgress", payload);
    }

    private static final class DownloadCancelledException extends Exception {
        private static final long serialVersionUID = 1L;
    }
}
