import { describe, expect, it, vi } from 'vitest';
import {
  checkForUpdates,
  isAllowedUpdateUrl,
  isNewerVersion,
  pickMacDmgAsset,
} from '../updates.js';

describe('in-app update checker', () => {
  it('compares SemVer versions accurately including prereleases and v prefixes', () => {
    expect(isNewerVersion('v0.2.0', '0.1.0')).toBe(true);
    expect(isNewerVersion('0.10.0', '0.2.0')).toBe(true);
    expect(isNewerVersion('1.0.0', '1.0.0-beta.1')).toBe(true);
    expect(isNewerVersion('1.0.0-beta.2', '1.0.0-beta.1')).toBe(true);

    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.1.0-beta.1', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.0.9', '0.1.0')).toBe(false);
    expect(isNewerVersion('nightly', '0.1.0')).toBe(false);
  });

  it('picks the matching architecture .dmg asset and validates GitHub HTTPS URLs', () => {
    const assets = [
      {
        name: 'Mino-0.2.0.dmg',
        browser_download_url:
          'https://github.com/patlov/mino/releases/download/v0.2.0/Mino-0.2.0.dmg',
      },
      {
        name: 'Mino-0.2.0-arm64.dmg',
        browser_download_url:
          'https://github.com/patlov/mino/releases/download/v0.2.0/Mino-0.2.0-arm64.dmg',
      },
      {
        name: 'Mino-0.2.0-arm64.zip',
        browser_download_url:
          'https://github.com/patlov/mino/releases/download/v0.2.0/Mino-0.2.0-arm64.zip',
      },
    ];

    expect(pickMacDmgAsset(assets, 'arm64')).toContain('Mino-0.2.0-arm64.dmg');
    expect(pickMacDmgAsset(assets, 'x64')).toContain('Mino-0.2.0.dmg');

    expect(isAllowedUpdateUrl('https://github.com/patlov/mino/releases/tag/v0.2.0')).toBe(true);
    expect(isAllowedUpdateUrl('https://objects.githubusercontent.com/file.dmg')).toBe(true);
    expect(isAllowedUpdateUrl('http://github.com/patlov/mino/releases')).toBe(false);
    expect(isAllowedUpdateUrl('https://evil.example/Mino.dmg')).toBe(false);
  });

  it('detects newer GitHub Releases, handles 404 before first release, and survives offline errors', async () => {
    const newerFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v0.2.0',
            html_url: 'https://github.com/patlov/mino/releases/tag/v0.2.0',
            body: 'Pino stacks & local Ollama Jev classification',
            assets: [
              {
                name: 'Mino-0.2.0-arm64.dmg',
                browser_download_url:
                  'https://github.com/patlov/mino/releases/download/v0.2.0/Mino-0.2.0-arm64.dmg',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    ) as unknown as typeof fetch;

    const newer = await checkForUpdates({
      currentVersion: '0.1.0',
      repo: 'patlov/mino',
      arch: 'arm64',
      fetchImpl: newerFetch,
    });
    expect(newer.updateAvailable).toBe(true);
    expect(newer.latestVersion).toBe('0.2.0');
    expect(newer.dmgUrl).toContain('Mino-0.2.0-arm64.dmg');

    const emptyFetch = vi.fn(
      async () => new Response('Not Found', { status: 404 }),
    ) as unknown as typeof fetch;
    const noRelease = await checkForUpdates({
      currentVersion: '0.1.0',
      repo: 'patlov/mino',
      fetchImpl: emptyFetch,
    });
    expect(noRelease.updateAvailable).toBe(false);
    expect(noRelease.latestVersion).toBeNull();
    expect(noRelease.error).toBeUndefined();

    const offlineFetch = vi.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const offline = await checkForUpdates({
      currentVersion: '0.1.0',
      repo: 'patlov/mino',
      fetchImpl: offlineFetch,
    });
    expect(offline.updateAvailable).toBe(false);
    expect(offline.error).toBe('network down');
  });
});
