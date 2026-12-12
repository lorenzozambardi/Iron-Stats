import { memo } from 'react';
import {
  AlertCircle,
  Download,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { formatBytes } from '../appUpdater';

export const UpdateBanner = memo(({ appUpdater }) => {
  if (!appUpdater?.showBanner) return null;

  const {
    status,
    release,
    progress,
    error,
    installUpdate,
    cancelUpdate,
    dismissBanner,
    openReleasePage,
  } = appUpdater;

  const versionLabel = release?.latestVersionName
    ? `v${release.latestVersionName}`
    : (release?.tagName || 'New version');
  const sizeLabel = formatBytes(release?.sizeBytes);

  const isDownloading = status === 'downloading';
  const isVerifying = status === 'verifying';
  const isPermission = status === 'permission-required';
  const isInstalling = status === 'installing';
  const isError = status === 'error';
  const showProgressBar = isDownloading || isVerifying;

  const downloadedText = formatBytes(progress?.bytesDownloaded);
  const totalText = formatBytes(progress?.totalBytes > 0 ? progress.totalBytes : release?.sizeBytes);
  const percent = Number.isFinite(progress?.percent) ? Math.max(0, Math.min(100, progress.percent)) : 0;

  let title = `Update ${versionLabel} available`;
  let subtitle = sizeLabel ? `${sizeLabel} · Installs in-place` : 'Installs in-place';

  if (isDownloading) {
    title = `Downloading ${versionLabel}…`;
    subtitle = totalText
      ? `${percent}% (${downloadedText || '0 B'} / ${totalText})`
      : (downloadedText || 'Starting download…');
  } else if (isVerifying) {
    title = `Verifying ${versionLabel}…`;
    subtitle = 'Checking SHA-256 & package signature';
  } else if (isPermission) {
    title = 'Permission required';
    subtitle = "Allow 'Install unknown apps' to finish updating";
  } else if (isInstalling) {
    title = `Installing ${versionLabel}`;
    subtitle = 'Confirm update in the Android installer';
  } else if (isError) {
    title = error?.isSignatureMismatch ? 'One-time reinstall required' : 'Update failed';
    subtitle = error?.message || 'Could not complete update.';
  }

  return (
    <div
      className={`app-update-banner${isError ? ' error' : ''}`}
      role="status"
      aria-live="polite"
    >
      <div className="app-update-banner-main">
        <div className="app-update-banner-info">
          <span className="app-update-banner-icon" aria-hidden="true">
            {isError ? (
              <AlertCircle size={16} />
            ) : isVerifying ? (
              <ShieldCheck size={16} />
            ) : isDownloading ? (
              <RefreshCw size={15} className="app-update-spin" />
            ) : (
              <Download size={16} />
            )}
          </span>
          <div className="app-update-banner-text">
            <span className="app-update-banner-title">{title}</span>
            <span className="app-update-banner-sub">{subtitle}</span>
          </div>
        </div>

        <div className="app-update-banner-actions">
          {isDownloading ? (
            <button
              type="button"
              className="settings-storage-pill-apply"
              onClick={cancelUpdate}
            >
              Cancel
            </button>
          ) : isError && error?.isSignatureMismatch ? (
            <button
              type="button"
              className="settings-storage-pill-primary"
              onClick={openReleasePage}
            >
              <ExternalLink size={12} />
              <span>GitHub</span>
            </button>
          ) : !isVerifying && !isPermission && !isInstalling ? (
            <button
              type="button"
              className="settings-storage-pill-primary"
              onClick={installUpdate}
            >
              <Download size={12} />
              <span>{isError ? 'Retry' : 'Update'}</span>
            </button>
          ) : null}

          {!isDownloading && !isVerifying && (
            <button
              type="button"
              className="app-update-dismiss-btn"
              onClick={dismissBanner}
              title="Dismiss"
              aria-label="Dismiss update banner"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {showProgressBar && (
        <div className="app-update-progress-track" aria-hidden="true">
          <div
            className="app-update-progress-fill"
            style={{ width: `${isVerifying ? 100 : percent}%` }}
          />
        </div>
      )}
    </div>
  );
});

UpdateBanner.displayName = 'UpdateBanner';
