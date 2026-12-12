import { describe, it, expect } from 'vitest';
import {
  AUTO_CHECK_INTERVAL_MS,
  classifyUpdateError,
  extractReleaseSummary,
  formatBytes,
  isNewerRelease,
  parseSemver,
  semverToVersionCode,
  shouldRunAutoUpdateCheck,
} from '../appUpdater';

describe('appUpdater helpers', () => {
  describe('parseSemver & semverToVersionCode', () => {
    it('parses standard and v-prefixed SemVer strings', () => {
      expect(parseSemver('1.0.0')).toEqual({ major: 1, minor: 0, patch: 0 });
      expect(parseSemver('v2.14.3')).toEqual({ major: 2, minor: 14, patch: 3 });
      expect(parseSemver('v1.2.3-rc.1')).toEqual({ major: 1, minor: 2, patch: 3 });
    });

    it('rejects legacy build tags and malformed strings', () => {
      expect(parseSemver('build-618ce28')).toBeNull();
      expect(parseSemver('1.0')).toBeNull();
      expect(parseSemver('')).toBeNull();
      expect(parseSemver(null)).toBeNull();
    });

    it('encodes SemVer into strictly monotonic Android versionCodes', () => {
      expect(semverToVersionCode('1.0.0')).toBe(1000000);
      expect(semverToVersionCode('v1.0.1')).toBe(1000001);
      expect(semverToVersionCode('1.2.3')).toBe(1002003);
      expect(semverToVersionCode('2.0.0')).toBe(2000000);
      expect(semverToVersionCode('1.999.999')).toBe(1999999);
      expect(semverToVersionCode('1.1000.0')).toBeNull();
      expect(semverToVersionCode('build-618ce28')).toBeNull();
    });
  });

  describe('isNewerRelease', () => {
    it('prefers positive numeric versionCode comparison', () => {
      expect(
        isNewerRelease({
          currentVersionName: '1.0.0',
          currentVersionCode: 1000000,
          latestVersionName: '1.0.1',
          latestVersionCode: 1000001,
        })
      ).toBe(true);

      expect(
        isNewerRelease({
          currentVersionName: '1.0.1',
          currentVersionCode: 1000001,
          latestVersionName: '1.0.1',
          latestVersionCode: 1000001,
        })
      ).toBe(false);

      expect(
        isNewerRelease({
          currentVersionName: '1.1.0',
          currentVersionCode: 1001000,
          latestVersionName: '1.0.9',
          latestVersionCode: 1000009,
        })
      ).toBe(false);
    });

    it('falls back to SemVer comparison when versionCode is missing', () => {
      expect(
        isNewerRelease({
          currentVersionName: '1.0.0',
          currentVersionCode: null,
          latestVersionName: 'v1.1.0',
          latestVersionCode: -1,
        })
      ).toBe(true);

      expect(
        isNewerRelease({
          currentVersionName: '1.2.0',
          currentVersionCode: null,
          latestVersionName: '1.2.0',
          latestVersionCode: -1,
        })
      ).toBe(false);
    });

    it('does not flag legacy build-<sha> tags as newer than SemVer installs', () => {
      expect(
        isNewerRelease({
          currentVersionName: '1.0.0',
          currentVersionCode: 1000000,
          latestVersionName: 'build-618ce28',
          latestVersionCode: -1,
        })
      ).toBe(false);
    });
  });

  describe('formatBytes', () => {
    it('formats byte counts cleanly', () => {
      expect(formatBytes(0)).toBe('');
      expect(formatBytes(-1)).toBe('');
      expect(formatBytes(512)).toBe('512 B');
      expect(formatBytes(2048)).toBe('2.0 KB');
      expect(formatBytes(8828994)).toBe('8.4 MB');
    });
  });

  describe('shouldRunAutoUpdateCheck', () => {
    it('throttles automatic checks using the configured interval', () => {
      const now = 1_700_000_000_000;
      expect(shouldRunAutoUpdateCheck(null, now)).toBe(true);
      expect(shouldRunAutoUpdateCheck(0, now)).toBe(true);
      expect(shouldRunAutoUpdateCheck(now - 60_000, now)).toBe(false);
      expect(shouldRunAutoUpdateCheck(now - AUTO_CHECK_INTERVAL_MS + 1000, now)).toBe(false);
      expect(shouldRunAutoUpdateCheck(now - AUTO_CHECK_INTERVAL_MS, now)).toBe(true);
    });
  });

  describe('extractReleaseSummary', () => {
    it('trims blank lines, strips Full Changelog links, and caps lines', () => {
      const raw = `
## What's Changed
* Add in-app updater
* Sign release APKs
* Fix fatigue model
* Extra item 4
* Extra item 5

**Full Changelog**: https://github.com/lorenzozambardi/Iron-Stats/compare/v1.0.0...v1.0.1
`;
      expect(extractReleaseSummary(raw, 3)).toBe(
        "## What's Changed\n* Add in-app updater\n* Sign release APKs"
      );
      expect(extractReleaseSummary('')).toBe('');
    });
  });

  describe('classifyUpdateError', () => {
    it('classifies native plugin error codes accurately', () => {
      expect(
        classifyUpdateError({ code: 'SIGNATURE_MISMATCH', message: 'Key differs' })
      ).toMatchObject({
        code: 'SIGNATURE_MISMATCH',
        message: 'Key differs',
        isSignatureMismatch: true,
        isPermissionDenied: false,
        isCancelled: false,
      });

      expect(classifyUpdateError({ code: 'PERMISSION_DENIED', message: 'Denied' })).toMatchObject({
        isPermissionDenied: true,
        isSignatureMismatch: false,
      });

      expect(classifyUpdateError({ code: 'CANCELLED', message: 'Cancelled' })).toMatchObject({
        isCancelled: true,
      });

      expect(classifyUpdateError({})).toMatchObject({
        code: 'UNKNOWN',
        isCancelled: false,
        isSignatureMismatch: false,
        isPermissionDenied: false,
      });
    });
  });
});
