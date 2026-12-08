import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UPDATE_FEED,
  compareVersions,
  isNewerVersion,
  migrateUpdateFeed,
  normalizeVersion,
  parseUpdateManifest,
  selectDownloadAsset,
  selectInstallAsset
} from './update';

describe('update manifest', () => {
  it('compares semantic versions, including pre-releases', () => {
    expect(isNewerVersion('0.1.1', '0.1.0')).toBe(true);
    expect(isNewerVersion('0.2', '0.1.9')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.0.9', '0.1.0')).toBe(false);
    expect(isNewerVersion('1.0.0', '1.0.0-beta.2')).toBe(true);
    expect(isNewerVersion('1.0.0-beta.2', '1.0.0-beta.1')).toBe(true);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('nope', '1.0.0')).toBeNull();
    expect(normalizeVersion('v0.2.0')).toBe('0.2.0');
  });

  it('replaces only the retired default feed and keeps custom feeds', () => {
    expect(migrateUpdateFeed('https://rajatmalik.dev/snapleaf/latest.json')).toBe(
      DEFAULT_UPDATE_FEED
    );
    expect(migrateUpdateFeed(' https://rajatmalik.dev/snapleaf/latest.json/ ')).toBe(
      DEFAULT_UPDATE_FEED
    );
    expect(migrateUpdateFeed('https://updates.example.com/latest.json')).toBe(
      'https://updates.example.com/latest.json'
    );
  });

  it('accepts a Snapleaf manifest', () => {
    const update = parseUpdateManifest(
      {
        version: '0.2.0',
        downloadUrl: 'https://rajatmalik.dev/snapleaf/Snapleaf-0.2.0-Setup.exe',
        notes: 'Numbered steps and a faster editor.',
        publishedAt: '2026-12-01T10:00:00Z'
      },
      '0.1.0'
    );
    expect(update).toMatchObject({
      version: '0.2.0',
      currentVersion: '0.1.0',
      notes: 'Numbered steps and a faster editor.',
      publishedAt: '2026-12-01T10:00:00Z'
    });
    expect(update?.downloadUrl).toContain('Snapleaf-0.2.0-Setup.exe');
    expect(update?.assets).toHaveLength(1);
    expect(selectInstallAsset(update?.assets ?? [], 'windows')?.name).toBe(
      'Snapleaf-0.2.0-Setup.exe'
    );
  });

  it('reads platform assets from a Snapleaf manifest', () => {
    const update = parseUpdateManifest(
      {
        version: '3.0.0',
        releaseUrl: 'https://github.com/malikrajat/snapleaf/releases/tag/v3.0.0',
        notes: 'Release notes',
        assets: [
          {
            name: 'Snapleaf-3.0.0-Setup.exe',
            url: 'https://github.com/malikrajat/snapleaf/releases/download/v3.0.0/Snapleaf-3.0.0-Setup.exe',
            size: 87_000_000,
            sha256: 'a'.repeat(64),
            platform: 'windows',
            kind: 'installer'
          },
          {
            name: 'Snapleaf-3.0.0-universal.dmg',
            url: 'https://github.com/malikrajat/snapleaf/releases/download/v3.0.0/Snapleaf-3.0.0-universal.dmg',
            size: 120_000_000,
            platform: 'macos',
            kind: 'installer'
          }
        ]
      },
      '2.1.0'
    );

    expect(update).not.toBeNull();
    expect(update?.assets).toHaveLength(2);
    expect(selectInstallAsset(update?.assets ?? [], 'windows')?.name).toBe(
      'Snapleaf-3.0.0-Setup.exe'
    );
    expect(selectInstallAsset(update?.assets ?? [], 'macos')?.name).toBe(
      'Snapleaf-3.0.0-universal.dmg'
    );
    expect(selectInstallAsset(update?.assets ?? [], 'linux')).toBeNull();
    expect(selectDownloadAsset(update?.assets ?? [], 'linux')).toBeNull();
  });

  it('accepts a GitHub latest-release payload with assets', () => {
    const update = parseUpdateManifest(
      {
        tag_name: 'v1.4.0',
        html_url: 'https://github.com/malikrajat/snapleaf/releases/tag/v1.4.0',
        body: 'Release notes',
        published_at: '2026-12-02T10:00:00Z',
        assets: [
          {
            name: 'Snapleaf-1.4.0-Setup.exe',
            browser_download_url:
              'https://github.com/malikrajat/snapleaf/releases/download/v1.4.0/Snapleaf-1.4.0-Setup.exe',
            size: 82_000_000,
            digest: `sha256:${'b'.repeat(64)}`
          }
        ]
      },
      '1.3.0'
    );
    expect(update?.version).toBe('1.4.0');
    expect(update?.releaseUrl).toContain('/releases/tag/v1.4.0');
    expect(update?.notes).toBe('Release notes');
    expect(update?.assets[0]?.sha256).toBe('b'.repeat(64));
  });

  it('picks the newest release from a GitHub releases list', () => {
    const update = parseUpdateManifest(
      [
        {
          tag_name: 'v1.4.0',
          html_url: 'https://github.com/malikrajat/snapleaf/releases/tag/v1.4.0',
          body: 'Older'
        },
        {
          tag_name: 'v1.5.0',
          html_url: 'https://github.com/malikrajat/snapleaf/releases/tag/v1.5.0',
          body: 'Newer'
        },
        { tag_name: 'v1.6.0', draft: true, html_url: 'https://example.com/draft' }
      ],
      '1.3.0'
    );
    expect(update?.version).toBe('1.5.0');
    expect(update?.notes).toBe('Newer');
  });

  it('classifies portable archives without treating them as installers', () => {
    const update = parseUpdateManifest(
      {
        version: '3.0.0',
        releaseUrl: 'https://github.com/malikrajat/snapleaf/releases/tag/v3.0.0',
        assets: [
          {
            name: 'Snapleaf-3.0.0-win-x64.zip',
            url: 'https://github.com/malikrajat/snapleaf/releases/download/v3.0.0/Snapleaf-3.0.0-win-x64.zip'
          }
        ]
      },
      '2.1.0'
    );
    expect(selectInstallAsset(update?.assets ?? [], 'windows')).toBeNull();
    expect(selectDownloadAsset(update?.assets ?? [], 'windows')?.name).toBe(
      'Snapleaf-3.0.0-win-x64.zip'
    );
  });

  it('picks the build for the architecture it is running on', () => {
    const update = parseUpdateManifest(
      {
        version: '3.0.0',
        releaseUrl: 'https://github.com/malikrajat/snapleaf/releases/tag/v3.0.0',
        assets: [
          {
            name: 'Snapleaf-3.0.0-linux-x64.AppImage',
            url: 'https://github.com/malikrajat/snapleaf/releases/download/v3.0.0/Snapleaf-3.0.0-linux-x64.AppImage'
          },
          {
            name: 'Snapleaf-3.0.0-linux-arm64.AppImage',
            url: 'https://github.com/malikrajat/snapleaf/releases/download/v3.0.0/Snapleaf-3.0.0-linux-arm64.AppImage'
          }
        ]
      },
      '2.1.0'
    );

    expect(selectInstallAsset(update?.assets ?? [], 'linux', 'x64')?.name).toBe(
      'Snapleaf-3.0.0-linux-x64.AppImage'
    );
    expect(selectInstallAsset(update?.assets ?? [], 'linux', 'arm64')?.name).toBe(
      'Snapleaf-3.0.0-linux-arm64.AppImage'
    );
  });

  it('does not trust a manifest that calls a portable archive an installer', () => {
    const update = parseUpdateManifest(
      {
        version: '3.0.0',
        releaseUrl: 'https://github.com/malikrajat/snapleaf/releases/tag/v3.0.0',
        assets: [
          {
            name: 'Snapleaf-3.0.0-win-x64.zip',
            url: 'https://github.com/malikrajat/snapleaf/releases/download/v3.0.0/Snapleaf-3.0.0-win-x64.zip',
            platform: 'windows',
            kind: 'installer'
          }
        ]
      },
      '2.1.0'
    );
    expect(selectInstallAsset(update?.assets ?? [], 'windows')).toBeNull();
    expect(selectDownloadAsset(update?.assets ?? [], 'windows')?.name).toBe(
      'Snapleaf-3.0.0-win-x64.zip'
    );
  });

  it('rejects unsafe or incomplete manifests', () => {
    expect(parseUpdateManifest({ version: '0.2.0' }, '0.1.0')).toBeNull();
    expect(
      parseUpdateManifest({ version: '0.2.0', downloadUrl: 'javascript:alert(1)' }, '0.1.0')
    ).toBeNull();
    expect(
      parseUpdateManifest({ version: 'not-a-version', downloadUrl: 'https://example.com' }, '0.1.0')
    ).toBeNull();
  });
});
