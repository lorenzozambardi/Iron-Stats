import { memo, useEffect, useRef } from 'react';
import {
  Timer,
  Edit,
  BarChart3,
  Search,
  Bot,
  Settings,
  Plus,
} from 'lucide-react';
import { SettingsPanel } from './SettingsPanel';

const NAV_ITEMS = [
  { id: 'stopwatch', label: 'Stopwatch', Icon: Timer },
  { id: 'editor', label: 'Editor', Icon: Edit },
  { id: 'dashboard', label: 'Dashboard', Icon: BarChart3 },
  { id: 'db', label: 'Exercise DB', Icon: Search },
  { id: 'generator', label: 'Generator', Icon: Bot },
];

export const DesktopSidebar = memo(({
  activeTab,
  onSelectTab,
  showDesktopSettings,
  setShowDesktopSettings,
  resetStorageDrawer,
  profiles,
  activeProfile,
  handleProfileSelect,
  currentProgram,
  handleProgramChange,
  programs,
  setShowNewProgramModal,
  syncStatus,
  editingProfileMd,
  settingsProps,
}) => {
  const settingsTriggerRef = useRef(null);
  const settingsPopoverRef = useRef(null);

  useEffect(() => {
    if (!showDesktopSettings) return;

    const handlePointerDown = (e) => {
      if (
        settingsPopoverRef.current?.contains(e.target) ||
        settingsTriggerRef.current?.contains(e.target)
      ) {
        return;
      }
      setShowDesktopSettings(false);
      resetStorageDrawer();
    };

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setShowDesktopSettings(false);
        resetStorageDrawer();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showDesktopSettings, setShowDesktopSettings, resetStorageDrawer]);

  const syncText =
    syncStatus === 'syncing'
      ? 'Saving...'
      : syncStatus === 'error'
        ? 'Sync Error'
        : syncStatus === 'saved'
          ? (editingProfileMd
            ? 'Synced · profile'
            : (currentProgram ? `Synced · ${currentProgram}` : 'Synced'))
          : 'Offline';

  const handleOpenNewProgram = () => {
    setShowDesktopSettings(false);
    resetStorageDrawer();
    setShowNewProgramModal(true);
  };

  const activeNavIndex = NAV_ITEMS.findIndex((item) => item.id === activeTab);

  return (
    <>
      <aside className="desktop-sidebar" aria-label="Primary navigation">
        <button
          type="button"
          className="desktop-sidebar-brand"
          onClick={() => {
            onSelectTab('editor');
            if (showDesktopSettings) {
              setShowDesktopSettings(false);
              resetStorageDrawer();
            }
          }}
          aria-label="Iron Stats Home"
          data-tooltip="Iron Stats"
        >
          <img
            src="/logo.png"
            alt=""
            className="desktop-sidebar-logo"
            width="28"
            height="28"
          />
          <span className="desktop-sidebar-brand-name">Iron Stats</span>
        </button>

        <nav className="desktop-sidebar-nav" aria-label="Workspace sections">
          {activeNavIndex >= 0 && (
            <div
              className="desktop-sidebar-nav-indicator"
              aria-hidden="true"
              style={{ transform: `translateY(${activeNavIndex * 52}px)` }}
            />
          )}
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                className={`desktop-sidebar-item${isActive ? ' active' : ''}`}
                onClick={() => {
                  onSelectTab(id);
                  if (showDesktopSettings) {
                    setShowDesktopSettings(false);
                    resetStorageDrawer();
                  }
                }}
                aria-current={isActive ? 'page' : undefined}
                aria-label={label}
                data-tooltip={label}
              >
                <span className="desktop-sidebar-item-icon" aria-hidden="true">
                  <Icon size={22} strokeWidth={2} />
                </span>
                <span className="desktop-sidebar-label">{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="desktop-sidebar-footer">
          <div className="desktop-sidebar-workspace">
            {profiles.length > 0 && (
              <div className="desktop-sidebar-workspace-row">
                <span className="desktop-sidebar-workspace-label">Profile</span>
                <select
                  className="desktop-sidebar-select"
                  aria-label="Active Profile"
                  value={activeProfile}
                  onChange={(e) => handleProfileSelect(e.target.value)}
                >
                  {profiles.map((prof) => (
                    <option key={prof} value={prof}>
                      {prof}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="desktop-sidebar-workspace-row">
              <span className="desktop-sidebar-workspace-label">Program</span>
              <div className="desktop-sidebar-program-controls">
                <select
                  className="desktop-sidebar-select"
                  aria-label="Active Program"
                  value={currentProgram}
                  onChange={(e) => handleProgramChange(e.target.value)}
                  disabled={programs.length === 0}
                >
                  {programs.length === 0 ? (
                    <option value="" disabled>No programs</option>
                  ) : (
                    programs.map((prog) => (
                      <option key={prog} value={prog}>
                        {prog}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  className="desktop-sidebar-add-btn"
                  onClick={handleOpenNewProgram}
                  title="Create New Program"
                  aria-label="Create New Program"
                >
                  <Plus size={13} />
                </button>
              </div>
            </div>

            <div className="desktop-sidebar-sync-row" title={syncText}>
              <span className={`status-dot ${syncStatus}`} aria-hidden="true" />
              <span className="desktop-sidebar-sync-text">{syncText}</span>
            </div>
          </div>

          <button
            ref={settingsTriggerRef}
            type="button"
            className={`desktop-sidebar-item desktop-sidebar-settings-btn${showDesktopSettings ? ' active' : ''}`}
            onClick={() => {
              setShowDesktopSettings((prev) => !prev);
              resetStorageDrawer();
            }}
            aria-expanded={showDesktopSettings}
            aria-haspopup="dialog"
            aria-label="Settings"
            data-tooltip="Settings"
          >
            <span className="desktop-sidebar-item-icon" aria-hidden="true" style={{ position: 'relative' }}>
              <Settings size={22} strokeWidth={2} />
              {settingsProps.appUpdater?.updateAvailable && (
                <span className="settings-btn-update-dot desktop-sidebar-update-dot" aria-label="Update available" />
              )}
            </span>
            <span className="desktop-sidebar-label">Settings</span>
          </button>
        </div>
      </aside>

      {showDesktopSettings && (
        <div
          ref={settingsPopoverRef}
          className="desktop-settings-popover"
          role="dialog"
          aria-label="Settings"
        >
          <SettingsPanel
            {...settingsProps}
            showProgramSelector={true}
            profiles={profiles}
            activeProfile={activeProfile}
            handleProfileSelect={handleProfileSelect}
            currentProgram={currentProgram}
            handleProgramChange={handleProgramChange}
            programs={programs}
            setShowNewProgramModal={handleOpenNewProgram}
            syncStatus={syncStatus}
          />
        </div>
      )}
    </>
  );
});

DesktopSidebar.displayName = 'DesktopSidebar';
