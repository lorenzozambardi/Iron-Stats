import { Capacitor, registerPlugin } from '@capacitor/core';

export const GITHUB_REPO = 'lorenzozambardi/Iron-Stats';
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const STORAGE_KEY_LAST_CHECK = 'iron_stats_update_last_check_ms';
export const STORAGE_KEY_DISMISSED_TAG = 'iron_stats_update_dismissed_tag';

const AppUpdater = registerPlugin('AppUpdater');

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i;

export function getBundledAppVersion() {
  return typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()
    ? __APP_VERSION__.trim().replace(/^v/i, '')
    : '1.0.0';
}

export function isAndroidNative() {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  return { major, minor, patch };
}

export function semverToVersionCode(raw) {
  const parsed = parseSemver(raw);
  if (!parsed) return null;
  if (parsed.major >= 2147 || parsed.minor >= 1000 || parsed.patch >= 1000) {
    return null;
  }
  return parsed.major * 1_000_000 + parsed.minor * 1_000 + parsed.patch;
}

export function isNewerRelease({
  currentVersionName,
  currentVersionCode,
  latestVersionName,
  latestVersionCode,
}) {
  if (
    Number.isFinite(latestVersionCode) &&
    latestVersionCode > 0 &&
    Number.isFinite(currentVersionCode) &&
    currentVersionCode > 0
  ) {
    return latestVersionCode > currentVersionCode;
  }

  const curr = parseSemver(currentVersionName);
  const next = parseSemver(latestVersionName);
  if (curr && next) {
    if (next.major !== curr.major) return next.major > curr.major;
    if (next.minor !== curr.minor) return next.minor > curr.minor;
    return next.patch > curr.patch;
  }
  return false;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

export function shouldRunAutoUpdateCheck(
  lastCheckedMs,
  nowMs = Date.now(),
  intervalMs = AUTO_CHECK_INTERVAL_MS
) {
  if (!Number.isFinite(lastCheckedMs) || lastCheckedMs <= 0) return true;
  if (!Number.isFinite(nowMs)) return false;
  return nowMs - lastCheckedMs >= intervalMs;
}

export function extractReleaseSummary(notes, maxLines = 4) {
  if (typeof notes !== 'string') return '';
  const cleanedLines = notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('**Full Changelog**'));
  if (cleanedLines.length === 0) return '';
  return cleanedLines.slice(0, maxLines).join('\n');
}

export function classifyUpdateError(err) {
  const code = String(err?.code || '').toUpperCase();
  const rawMessage = typeof err?.message === 'string' && err.message.trim()
    ? err.message.trim()
    : 'Update failed. Please try again.';
  return {
    code: code || 'UNKNOWN',
    message: rawMessage,
    isCancelled: code === 'CANCELLED',
    isSignatureMismatch: code === 'SIGNATURE_MISMATCH',
    isPermissionDenied: code === 'PERMISSION_DENIED',
  };
}

function safeStorageGet(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value === null || value === undefined) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, String(value));
    }
  } catch {
    // Ignore storage errors
  }
}

export function getLastCheckTimestamp() {
  const raw = safeStorageGet(STORAGE_KEY_LAST_CHECK);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function setLastCheckTimestamp(ms = Date.now()) {
  safeStorageSet(STORAGE_KEY_LAST_CHECK, ms);
}

export function getDismissedUpdateTag() {
  return safeStorageGet(STORAGE_KEY_DISMISSED_TAG) || '';
}

export function setDismissedUpdateTag(tagName) {
  safeStorageSet(STORAGE_KEY_DISMISSED_TAG, tagName || null);
}

export async function getNativeAppInfo() {
  return AppUpdater.getAppInfo();
}

export async function checkNativeForUpdate(repo = GITHUB_REPO) {
  return AppUpdater.checkForUpdate({ repo });
}

export async function downloadAndInstallNativeUpdate(release) {
  return AppUpdater.downloadAndInstall({
    apkUrl: release.apkUrl,
    apkFileName: release.apkFileName,
    sha256: release.sha256 || '',
    sizeBytes: Number.isFinite(release.sizeBytes) ? release.sizeBytes : -1,
    expectedVersionCode: Number.isFinite(release.latestVersionCode) ? release.latestVersionCode : -1,
  });
}

export async function cancelNativeUpdateDownload() {
  return AppUpdater.cancelDownload();
}

export async function openExternalReleaseUrl(url) {
  return AppUpdater.openExternalUrl({ url });
}

export async function addUpdateProgressListener(callback) {
  return AppUpdater.addListener('updateProgress', callback);
}
