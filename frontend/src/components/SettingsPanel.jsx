import { memo, startTransition, useEffect, useLayoutEffect, useOptimistic, useRef, useState } from 'react';
import {
  FolderOpen,
  ChevronDown,
  AlertCircle,
  RotateCcw,
  RefreshCw,
  Plus,
  SlidersHorizontal,
  Check,
  Download,
  ExternalLink
} from 'lucide-react';
import { DATE_FORMATS } from '../profileUtils';
import { extractReleaseSummary, formatBytes } from '../appUpdater';

const resolveColor = (value, list, colorKey = 'color') => {
  if (!value) return '#000000';
  if (value.startsWith('#')) return value;
  const match = list.find(item => item.id === value);
  return match ? match[colorKey] : '#000000';
};

const resolveLabel = (value, list) => {
  if (!value) return 'Custom';
  if (value.startsWith('#')) return value.toUpperCase();
  const match = list.find(item => item.id === value);
  return match ? match.label : value;
};

export const SettingsPanel = memo(({
  editorType,
  setEditorType,
  editorMode,
  setEditorMode,
  appPalette,
  setAppPalette,
  APP_PALETTES,
  secAccentPalette,
  setSecAccentPalette,
  dashboardPalette = 'warm',
  setDashboardPalette,
  bgPalette,
  setBgPalette,
  BG_PALETTES,
  secPalette,
  setSecPalette,
  SEC_PALETTES,
  // Optional program / storage controls
  showProgramSelector = false,
  profiles = [],
  activeProfile = '',
  handleProfileSelect,
  currentProgram,
  handleProgramChange,
  programs,
  setShowNewProgramModal,
  syncStatus,
  // Storage settings
  storageDrawerRef,
  getStorageConfig,
  handlePickFolder,
  storagePickError,
  handleResetStorage,
  pendingDirType,
  setPendingDirType,
  pendingSubfolder,
  setPendingSubfolder,
  applyStorageConfig,
  dateFormat,
  setDateFormat,
  appUpdater,
}) => {
  const [openColorSlot, setOpenColorSlot] = useState(null);
  const [hexDrafts, setHexDrafts] = useState({});
  const [optimisticEditorType, setOptimisticEditorType] = useOptimistic(editorType);
  const [isStorageOpen, setIsStorageOpen] = useState(false);
  const [storageHeight, setStorageHeight] = useState(0);
  const storageContentRef = useRef(null);
  const drawerOwnerTokenRef = useRef({});

  const handleEditorTypeChange = (nextType) => {
    if (nextType === optimisticEditorType) return;
    localStorage.setItem('editor-type', nextType);
    startTransition(() => {
      setOptimisticEditorType(nextType);
      setEditorType(nextType);
      if (nextType === 'easy' && editorMode === 'split') {
        setEditorMode('edit');
      }
    });
  };

  useEffect(() => {
    if (!storageDrawerRef) return;
    const owner = drawerOwnerTokenRef.current;
    if (isStorageOpen) {
      storageDrawerRef.current = {
        owner,
        isOpen: true,
        close: () => setIsStorageOpen(false)
      };
    } else if (storageDrawerRef.current?.owner === owner) {
      storageDrawerRef.current = { owner: null, isOpen: false, close: null };
    }
    return () => {
      if (storageDrawerRef.current?.owner === owner) {
        storageDrawerRef.current = { owner: null, isOpen: false, close: null };
      }
    };
  }, [storageDrawerRef, isStorageOpen]);

  useLayoutEffect(() => {
    const el = storageContentRef.current;
    if (!el || !isStorageOpen) return;
    const measure = () => setStorageHeight(el.scrollHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isStorageOpen, storagePickError]);

  const toggleStorageDrawer = () => {
    setIsStorageOpen(prev => !prev);
  };

  const toggleSlot = (slot) => {
    setOpenColorSlot(prev => (prev === slot ? null : slot));
  };

  const colorRows = [
    {
      id: 'accent',
      label: 'Accent',
      value: appPalette,
      onChange: setAppPalette,
      items: APP_PALETTES,
      colorKey: 'color',
      allowHex: false,
      isDark: false
    },
    {
      id: 'secondary',
      label: 'Secondary',
      value: secAccentPalette,
      onChange: setSecAccentPalette,
      items: APP_PALETTES,
      colorKey: 'color',
      allowHex: false,
      isDark: false
    },
    {
      id: 'background',
      label: 'Background',
      value: bgPalette,
      onChange: setBgPalette,
      items: BG_PALETTES,
      colorKey: 'primary',
      allowHex: true,
      isDark: true
    },
    {
      id: 'surface',
      label: 'Surface',
      value: secPalette,
      onChange: setSecPalette,
      items: SEC_PALETTES,
      colorKey: 'color',
      allowHex: true,
      isDark: true
    }
  ];

  const syncText =
    syncStatus === 'syncing'
      ? 'Saving...'
      : syncStatus === 'error'
        ? 'Sync Error'
        : syncStatus === 'saved'
          ? (currentProgram ? `Synced with ${currentProgram}` : 'Synced')
          : 'Offline';

  return (
    <div className="settings-panel-root">
      <div className="settings-panel-header">
        <SlidersHorizontal size={15} className="settings-header-icon" />
        <span className="settings-header-title">Settings</span>
      </div>

      {/* Workspace Section */}
      <div className="settings-section">
        <div className="settings-section-label">Workspace</div>
        <div className="settings-group-card">
          {showProgramSelector && profiles.length > 0 && (
            <div className="settings-group-row settings-program-row-wrap" style={{ borderBottom: '1px solid var(--border-color)' }}>
              <div className="settings-program-left">
                <span className="settings-row-label">Profile</span>
              </div>
              <div className="settings-program-controls">
                <select
                  className="settings-program-select"
                  value={activeProfile}
                  onChange={(e) => handleProfileSelect?.(e.target.value)}
                  aria-label="Active Profile"
                >
                  {profiles.map((prof) => (
                    <option key={prof} value={prof}>
                      {prof}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {showProgramSelector && (
            <div className="settings-group-row settings-program-row-wrap">
              <div className="settings-program-left">
                <span className="settings-row-label">Program</span>
                <div className="settings-sync-row">
                  <span className={`status-dot ${syncStatus}`} />
                  <span className="settings-sync-text">{syncText}</span>
                </div>
              </div>
              <div className="settings-program-controls">
                <select
                  className="settings-program-select"
                  value={currentProgram}
                  onChange={(e) => handleProgramChange(e.target.value)}
                  aria-label="Active Program"
                  disabled={programs.length === 0}
                >
                  {programs.length === 0 ? (
                    <option value="" disabled>No programs</option>
                  ) : (
                    programs.map(prog => (
                      <option key={prog} value={prog}>
                        {prog}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  className="settings-icon-btn"
                  onClick={() => setShowNewProgramModal(true)}
                  title="Create New Program"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>
          )}

          {/* Storage Folder Accordion */}
          <div className={`storage-settings-container${showProgramSelector ? ' with-divider' : ''}`}>
            <button
              type="button"
              className="storage-toggle-btn settings-storage-btn"
              onClick={toggleStorageDrawer}
              aria-expanded={isStorageOpen}
            >
              <FolderOpen size={15} className="icon-folder" />
              <span style={{ flex: 1 }}>Storage Folder</span>
              <ChevronDown size={14} className={`storage-chevron${isStorageOpen ? ' open' : ''}`} />
            </button>

            {(() => {
              const cfg = getStorageConfig();
              const isCustom = cfg.dirType === 'custom' && cfg.safUri;
              const currentPathLabel = isCustom
                ? cfg.safDisplayName
                : (cfg.dirType === 'data'
                  ? `Private/${cfg.subfolder || '(root)'}`
                  : `Documents/${cfg.subfolder || '(root)'}`);
              const resolvedHeight = isStorageOpen ? (storageHeight || 220) : 0;
              return (
                <div
                  className={`settings-storage-collapse${isStorageOpen ? ' open' : ''}`}
                  style={{
                    height: `${resolvedHeight}px`,
                    opacity: isStorageOpen ? 1 : 0,
                    pointerEvents: isStorageOpen ? 'auto' : 'none'
                  }}
                  aria-hidden={!isStorageOpen}
                >
                  <div ref={storageContentRef} className="storage-panel settings-storage-drawer">
                      <div className="settings-storage-current">
                        <div className="settings-storage-current-info">
                          <span className="settings-storage-sublabel">Current</span>
                          <span className={`settings-storage-path${isCustom ? ' custom' : ''}`}>
                            {currentPathLabel}
                          </span>
                        </div>
                        <div className="settings-storage-current-actions">
                          <button type="button" className="settings-storage-pill-primary" onClick={handlePickFolder}>
                            <FolderOpen size={13} />
                            <span>Pick Folder</span>
                          </button>
                          {isCustom && (
                            <button
                              type="button"
                              className="settings-icon-btn"
                              onClick={handleResetStorage}
                              title="Reset to Default"
                            >
                              <RotateCcw size={13} />
                            </button>
                          )}
                        </div>
                      </div>

                      {storagePickError && (
                        <div className="storage-error-alert">
                          <AlertCircle size={14} style={{ flexShrink: 0 }} />
                          <span>{storagePickError}</span>
                        </div>
                      )}

                      <div className="settings-storage-standard">
                        <span className="settings-storage-sublabel">Standard Location</span>

                        <div className="settings-storage-row">
                          <span className="settings-row-label">Location</span>
                          <select
                            className="settings-program-select settings-storage-select"
                            value={pendingDirType === 'custom' ? 'documents' : pendingDirType}
                            onChange={e => setPendingDirType(e.target.value)}
                            aria-label="Location Type"
                          >
                            <option value="documents">Public Documents</option>
                            <option value="data">Private Storage</option>
                          </select>
                        </div>

                        <div className="settings-storage-row">
                          <span className="settings-row-label">Subfolder</span>
                          <input
                            type="text"
                            className="settings-storage-input"
                            value={pendingSubfolder}
                            onChange={e => setPendingSubfolder(e.target.value)}
                            placeholder="Iron Stats"
                            aria-label="Subfolder Name"
                          />
                        </div>

                        <div className="settings-storage-footer">
                          <span className="settings-storage-preview">
                            {pendingDirType === 'data'
                              ? `Private/${pendingSubfolder || '(root)'}`
                              : `Documents/${pendingSubfolder || '(root)'}`}
                          </span>
                          <button type="button" className="settings-storage-pill-apply" onClick={applyStorageConfig}>
                            <RefreshCw size={12} />
                            <span>Apply</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
              );
            })()}
          </div>
        </div>
      </div>

      {/* Editor Section */}
      <div className="settings-section">
        <div className="settings-section-label">Editor Mode</div>
        <div className="settings-pill-toggle settings-segmented">
          <div className={`settings-pill-indicator ${optimisticEditorType}`} />
          <button
            type="button"
            onClick={() => handleEditorTypeChange('manual')}
            className={`settings-pill-btn ${optimisticEditorType === 'manual' ? 'active' : ''}`}
          >
            Manual
          </button>
          <button
            type="button"
            onClick={() => handleEditorTypeChange('easy')}
            className={`settings-pill-btn ${optimisticEditorType === 'easy' ? 'active' : ''}`}
          >
            Easy
          </button>
        </div>
      </div>

      {/* Date Format Section */}
      {setDateFormat && (
        <div className="settings-section">
          <div className="settings-section-label">Preferences</div>
          <div className="settings-group-card">
            <div className="settings-group-row">
              <span className="settings-row-label">Date Format</span>
              <select
                className="settings-program-select"
                value={dateFormat || 'dd/mm/yyyy'}
                onChange={(e) => setDateFormat(e.target.value)}
                aria-label="Date Format"
              >
                {DATE_FORMATS.map((fmt) => (
                  <option key={fmt.id} value={fmt.id}>
                    {fmt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {/* Appearance Section */}
      <div className="settings-section">
        <div className="settings-section-label">Appearance</div>
        <div className="settings-group-card">
          {setDashboardPalette && (
            <div className="settings-color-row-group">
              <div className="settings-group-row" style={{ gap: '12px' }}>
                <span className="settings-row-label">Dashboard</span>
                <div className="settings-pill-toggle compact" role="group" aria-label="Dashboard palette">
                  <div className={`settings-pill-indicator ${dashboardPalette === 'multicolor' ? 'right' : 'left'}`} />
                  <button
                    type="button"
                    onClick={() => setDashboardPalette('warm')}
                    className={`settings-pill-btn ${dashboardPalette !== 'multicolor' ? 'active' : ''}`}
                    aria-pressed={dashboardPalette !== 'multicolor'}
                  >
                    Warm
                  </button>
                  <button
                    type="button"
                    onClick={() => setDashboardPalette('multicolor')}
                    className={`settings-pill-btn ${dashboardPalette === 'multicolor' ? 'active' : ''}`}
                    aria-pressed={dashboardPalette === 'multicolor'}
                  >
                    Multicolor
                  </button>
                </div>
              </div>
            </div>
          )}
          {colorRows.map((row, idx) => {
            const isOpen = openColorSlot === row.id;
            const activeColor = resolveColor(row.value, row.items, row.colorKey);
            const activeLabel = resolveLabel(row.value, row.items);
            const isHexValue = typeof row.value === 'string' && row.value.startsWith('#');

            return (
              <div
                key={row.id}
                className={`settings-color-row-group${idx > 0 || setDashboardPalette ? ' with-divider' : ''}${isOpen ? ' open' : ''}`}
              >
                <button
                  type="button"
                  className="settings-color-row-btn"
                  onClick={() => toggleSlot(row.id)}
                  aria-expanded={isOpen}
                >
                  <span className="settings-row-label">{row.label}</span>
                  <span className="settings-color-value">
                    <span className="settings-color-name">{activeLabel}</span>
                    <span
                      className="settings-color-dot"
                      style={{ background: activeColor }}
                    />
                    <ChevronDown size={14} className={`settings-row-chevron${isOpen ? ' open' : ''}`} />
                  </span>
                </button>

                {isOpen && (() => {
                  const defaultItems = row.items.filter(item => !item.group);
                  const warmItems = row.items.filter(item => item.group === 'warm');
                  const renderSwatch = (item) => {
                    const swatchColor = item[row.colorKey];
                    const selected = row.value === item.id;
                    const checkColor = item.contrast || 'var(--white)';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setHexDrafts(prev => {
                            const next = { ...prev };
                            delete next[row.id];
                            return next;
                          });
                          row.onChange(item.id);
                        }}
                        className={`settings-swatch-btn${row.isDark ? ' dark' : ''}${selected ? ' selected' : ''}`}
                        style={{ background: swatchColor }}
                        title={item.label}
                        aria-label={`${row.label}: ${item.label}`}
                      >
                        {selected && (
                          <Check
                            size={12}
                            strokeWidth={3}
                            className="settings-swatch-check"
                            style={{
                              color: checkColor,
                              filter: checkColor === '#090909' ? 'none' : undefined,
                            }}
                          />
                        )}
                      </button>
                    );
                  };
                  return (
                  <div className="settings-swatch-drawer">
                    <div className="settings-swatch-grid">
                      {defaultItems.map(renderSwatch)}
                    </div>

                    {warmItems.length > 0 && (
                      <div className="settings-swatch-group">
                        <span className="settings-swatch-group-label">Editor palette</span>
                        <div className="settings-swatch-grid warm">
                          {warmItems.map(renderSwatch)}
                        </div>
                      </div>
                    )}

                    {row.allowHex && (
                      <div className="settings-hex-row">
                        <span className="settings-hex-label">Custom</span>
                        <div className="settings-hex-chip">
                          <span
                            className="settings-hex-dot"
                            style={{ background: isHexValue ? row.value : activeColor }}
                          />
                          <span className="settings-hex-hash">#</span>
                          <input
                            type="text"
                            className="settings-hex-input"
                            value={hexDrafts[row.id] !== undefined ? hexDrafts[row.id] : (isHexValue ? row.value.substring(1) : '')}
                            onChange={(e) => {
                              const clean = e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 6);
                              setHexDrafts(prev => ({ ...prev, [row.id]: clean }));
                              if (clean.length === 3 || clean.length === 6) {
                                row.onChange('#' + clean);
                              }
                            }}
                            onBlur={() => {
                              setHexDrafts(prev => {
                                const next = { ...prev };
                                delete next[row.id];
                                return next;
                              });
                            }}
                            placeholder="000000"
                            maxLength={6}
                            aria-label={`${row.label} hex color`}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      </div>
      {/* App & Updates Section */}
      {appUpdater && (
        <div className="settings-section">
          <div className="settings-section-label">App</div>
          <div className="settings-group-card">
            <div className="settings-group-row">
              <span className="settings-row-label">Version</span>
              <span className="settings-version-badge">
                {appUpdater.updateAvailable && <span className="settings-update-dot" aria-hidden="true" />}
                <span>v{appUpdater.appVersion}</span>
              </span>
            </div>

            {appUpdater.isAndroid && (() => {
              const {
                status,
                release,
                progress,
                error,
                updateAvailable,
                checkForUpdates,
                installUpdate,
                cancelUpdate,
                openReleasePage,
              } = appUpdater;

              const isChecking = status === 'checking';
              const isDownloading = status === 'downloading';
              const isVerifying = status === 'verifying';
              const isPermission = status === 'permission-required';
              const isInstalling = status === 'installing';
              const isError = status === 'error';

              const latestLabel = release?.latestVersionName
                ? `v${release.latestVersionName}`
                : (release?.tagName || '');
              const sizeLabel = formatBytes(release?.sizeBytes);
              const percent = Number.isFinite(progress?.percent)
                ? Math.max(0, Math.min(100, progress.percent))
                : 0;
              const downloadedLabel = formatBytes(progress?.bytesDownloaded);
              const totalLabel = formatBytes(
                progress?.totalBytes > 0 ? progress.totalBytes : release?.sizeBytes
              );
              const releaseSummary = extractReleaseSummary(release?.releaseNotes, 4);

              let statusText = 'Check GitHub for new APK releases';
              if (isChecking) statusText = 'Checking for updates…';
              else if (status === 'up-to-date') statusText = 'You are on the latest version';
              else if (isDownloading) {
                statusText = totalLabel
                  ? `Downloading ${latestLabel} · ${percent}% (${downloadedLabel || '0 B'} / ${totalLabel})`
                  : `Downloading ${latestLabel}…`;
              } else if (isVerifying) statusText = 'Verifying SHA-256 & signature…';
              else if (isPermission) statusText = "Enable 'Install unknown apps' in Android Settings";
              else if (isInstalling) statusText = 'Confirm update in the Android installer';
              else if (updateAvailable) {
                statusText = sizeLabel
                  ? `Update ${latestLabel} ready (${sizeLabel})`
                  : `Update ${latestLabel} available`;
              }

              return (
                <div className="settings-update-panel">
                  <div className="settings-update-status-row">
                    <span className={`settings-update-status-text${updateAvailable ? ' available' : ''}`}>
                      {statusText}
                    </span>
                  </div>

                  {(isDownloading || isVerifying) && (
                    <div className="app-update-progress-track" aria-hidden="true">
                      <div
                        className="app-update-progress-fill"
                        style={{ width: `${isVerifying ? 100 : percent}%` }}
                      />
                    </div>
                  )}

                  {updateAvailable && releaseSummary && !isDownloading && !isVerifying && (
                    <pre className="settings-update-notes">{releaseSummary}</pre>
                  )}

                  {isError && error && (
                    <div className="storage-error-alert">
                      <AlertCircle size={14} style={{ flexShrink: 0 }} />
                      <span>{error.message}</span>
                    </div>
                  )}

                  <div className="settings-update-actions">
                    {isDownloading ? (
                      <button
                        type="button"
                        className="settings-storage-pill-apply"
                        onClick={cancelUpdate}
                      >
                        Cancel Download
                      </button>
                    ) : updateAvailable ? (
                      <>
                        {isError && error?.isSignatureMismatch ? (
                          <button
                            type="button"
                            className="settings-storage-pill-primary"
                            onClick={openReleasePage}
                          >
                            <ExternalLink size={13} />
                            <span>Open GitHub Release</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="settings-storage-pill-primary"
                            onClick={installUpdate}
                            disabled={isVerifying || isPermission || isInstalling}
                          >
                            <Download size={13} />
                            <span>{isError ? 'Retry Update' : `Install ${latestLabel}`}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="settings-icon-btn"
                          onClick={() => checkForUpdates({ manual: true })}
                          disabled={isChecking || isVerifying || isPermission}
                          title="Re-check for updates"
                          aria-label="Re-check for updates"
                        >
                          <RefreshCw size={13} className={isChecking ? 'app-update-spin' : ''} />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="settings-storage-pill-apply"
                        onClick={() => checkForUpdates({ manual: true })}
                        disabled={isChecking}
                      >
                        <RefreshCw size={12} className={isChecking ? 'app-update-spin' : ''} />
                        <span>{isChecking ? 'Checking…' : 'Check for Updates'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
});

SettingsPanel.displayName = 'SettingsPanel';
