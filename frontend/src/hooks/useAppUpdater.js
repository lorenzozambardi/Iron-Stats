import { useCallback, useEffect, useRef, useState } from 'react';
import {
  GITHUB_REPO,
  addUpdateProgressListener,
  cancelNativeUpdateDownload,
  checkNativeForUpdate,
  classifyUpdateError,
  downloadAndInstallNativeUpdate,
  getBundledAppVersion,
  getDismissedUpdateTag,
  getLastCheckTimestamp,
  getNativeAppInfo,
  isAndroidNative,
  openExternalReleaseUrl,
  setDismissedUpdateTag,
  setLastCheckTimestamp,
  shouldRunAutoUpdateCheck,
} from '../appUpdater';

const AUTO_CHECK_STARTUP_DELAY_MS = 1500;

export function useAppUpdater() {
  const isAndroid = isAndroidNative();

  const [appVersion, setAppVersion] = useState(() => getBundledAppVersion());
  const [appVersionCode, setAppVersionCode] = useState(null);
  const [status, setStatus] = useState('idle');
  const [release, setRelease] = useState(null);
  const [progress, setProgress] = useState({
    stage: 'idle',
    bytesDownloaded: 0,
    totalBytes: -1,
    percent: 0,
  });
  const [error, setError] = useState(null);
  const [lastCheckedAt, setLastCheckedAt] = useState(() => getLastCheckTimestamp());
  const [dismissedTag, setDismissedTag] = useState(() => getDismissedUpdateTag());

  const busyRef = useRef(false);

  const checkForUpdates = useCallback(async ({ manual = true } = {}) => {
    if (!isAndroid || busyRef.current) return null;
    busyRef.current = true;
    setError(null);
    if (manual) {
      setStatus('checking');
    }

    try {
      const result = await checkNativeForUpdate(GITHUB_REPO);
      const now = Date.now();
      setLastCheckTimestamp(now);
      setLastCheckedAt(now);

      if (result?.currentVersionName) {
        setAppVersion(result.currentVersionName);
      }
      if (Number.isFinite(result?.currentVersionCode)) {
        setAppVersionCode(result.currentVersionCode);
      }

      if (result?.updateAvailable) {
        setRelease(result);
        setStatus('available');
      } else {
        setRelease(null);
        setStatus(manual ? 'up-to-date' : 'idle');
      }
      return result;
    } catch (err) {
      if (manual) {
        setError(classifyUpdateError(err));
        setStatus('error');
      }
      return null;
    } finally {
      busyRef.current = false;
    }
  }, [isAndroid]);

  const installUpdate = useCallback(async () => {
    if (!isAndroid || !release?.apkUrl || busyRef.current) return;
    busyRef.current = true;
    setError(null);
    setStatus('downloading');
    setProgress({
      stage: 'downloading',
      bytesDownloaded: 0,
      totalBytes: Number.isFinite(release.sizeBytes) ? release.sizeBytes : -1,
      percent: 0,
    });

    try {
      await downloadAndInstallNativeUpdate(release);
      setStatus('installing');
    } catch (err) {
      const parsed = classifyUpdateError(err);
      if (parsed.isCancelled) {
        setStatus('available');
        setError(null);
      } else {
        setError(parsed);
        setStatus('error');
      }
    } finally {
      busyRef.current = false;
    }
  }, [isAndroid, release]);

  const cancelUpdate = useCallback(async () => {
    if (!isAndroid) return;
    try {
      await cancelNativeUpdateDownload();
    } catch {
      // Ignore cancel errors
    }
  }, [isAndroid]);

  const dismissBanner = useCallback(() => {
    if (release?.tagName) {
      setDismissedUpdateTag(release.tagName);
      setDismissedTag(release.tagName);
    }
    if (status === 'error') {
      setError(null);
      setStatus(release ? 'available' : 'idle');
    }
  }, [release, status]);

  const openReleasePage = useCallback(async () => {
    const targetUrl = release?.releaseUrl || `https://github.com/${GITHUB_REPO}/releases/latest`;
    if (isAndroid) {
      try {
        await openExternalReleaseUrl(targetUrl);
        return;
      } catch {
        // Fallback to window.open
      }
    }
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  }, [isAndroid, release]);

  useEffect(() => {
    if (!isAndroid) return undefined;

    let cancelled = false;
    let listenerHandle = null;

    getNativeAppInfo()
      .then((info) => {
        if (cancelled || !info) return;
        if (info.versionName) setAppVersion(info.versionName);
        if (Number.isFinite(info.versionCode)) setAppVersionCode(info.versionCode);
      })
      .catch(() => {
        // Fall back to bundled version
      });

    addUpdateProgressListener((event) => {
      if (cancelled || !event) return;
      const stage = event.stage || 'downloading';
      setProgress({
        stage,
        bytesDownloaded: Number.isFinite(event.bytesDownloaded) ? event.bytesDownloaded : 0,
        totalBytes: Number.isFinite(event.totalBytes) ? event.totalBytes : -1,
        percent: Number.isFinite(event.percent) ? event.percent : 0,
      });
      if (stage === 'downloading') setStatus('downloading');
      else if (stage === 'verifying') setStatus('verifying');
      else if (stage === 'permission_required') setStatus('permission-required');
      else if (stage === 'installing') setStatus('installing');
    })
      .then((handle) => {
        if (cancelled) {
          handle?.remove?.();
        } else {
          listenerHandle = handle;
        }
      })
      .catch(() => {
        // Non-fatal if listener registration fails
      });

    let startupTimer = null;
    if (shouldRunAutoUpdateCheck(getLastCheckTimestamp())) {
      startupTimer = setTimeout(() => {
        if (!cancelled) {
          checkForUpdates({ manual: false });
        }
      }, AUTO_CHECK_STARTUP_DELAY_MS);
    }

    return () => {
      cancelled = true;
      if (startupTimer) clearTimeout(startupTimer);
      listenerHandle?.remove?.();
    };
  }, [isAndroid, checkForUpdates]);

  const updateAvailable = Boolean(release?.updateAvailable);
  const isBusy =
    status === 'checking' ||
    status === 'downloading' ||
    status === 'verifying' ||
    status === 'permission-required';

  const isBannerDismissed = Boolean(release?.tagName && dismissedTag === release.tagName);
  const showBanner = Boolean(
    isAndroid &&
    (
      (updateAvailable && !isBannerDismissed) ||
      status === 'downloading' ||
      status === 'verifying' ||
      status === 'permission-required' ||
      status === 'installing' ||
      (status === 'error' && release && !isBannerDismissed)
    )
  );

  return {
    isAndroid,
    appVersion,
    appVersionCode,
    status,
    release,
    progress,
    error,
    lastCheckedAt,
    updateAvailable,
    isBusy,
    showBanner,
    checkForUpdates,
    installUpdate,
    cancelUpdate,
    dismissBanner,
    openReleasePage,
  };
}
