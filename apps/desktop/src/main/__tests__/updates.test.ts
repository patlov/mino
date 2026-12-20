import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildMacSwapScript,
  checkForUpdates,
  detectMacAppBundlePath,
  downloadUpdateAsset,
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

  it('detects packaged macOS .app bundles and rejects dev/non-macOS binaries', () => {
    expect(detectMacAppBundlePath('/Applications/Mino.app/Contents/MacOS/Mino', 'darwin')).toBe(
      '/Applications/Mino.app',
    );
    expect(
      detectMacAppBundlePath(
        '/Users/patlov/mino/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
        'darwin',
      ),
    ).toBeNull();
    expect(
      detectMacAppBundlePath('/Applications/Mino.app/Contents/MacOS/Mino', 'linux'),
    ).toBeNull();
  });

  it('supports private-repo GitHub tokens and streams asset downloads without leaking auth on redirect', async () => {
    const authFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.authorization).toBe('Bearer ghp_secret123');
      return new Response(
        JSON.stringify({
          tag_name: 'v0.2.2',
          html_url: 'https://github.com/patlov/mino/releases/tag/v0.2.2',
          assets: [
            {
              name: 'Mino-0.2.2-arm64.dmg',
              url: 'https://api.github.com/repos/patlov/mino/releases/assets/9911',
              browser_download_url:
                'https://github.com/patlov/mino/releases/download/v0.2.2/Mino-0.2.2-arm64.dmg',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const info = await checkForUpdates({
      currentVersion: '0.2.1',
      repo: 'patlov/mino',
      arch: 'arm64',
      githubToken: 'ghp_secret123',
      platform: 'darwin',
      execPath: '/Applications/Mino.app/Contents/MacOS/Mino',
      fetchImpl: authFetch,
    });
    expect(info.updateAvailable).toBe(true);
    expect(info.canInstallInApp).toBe(true);
    expect(info.dmgAssetApiUrl).toBe(
      'https://api.github.com/repos/patlov/mino/releases/assets/9911',
    );

    // Download via API URL -> 302 redirect to S3 -> S3 must NOT receive Authorization header!
    const tmp = mkdtempSync(join(tmpdir(), 'mino-dl-test-'));
    try {
      const destPath = join(tmp, 'Mino-0.2.2.dmg');
      const payload = Buffer.from('FAKE-DMG-BINARY-DATA-'.repeat(64));
      const progressPercents: number[] = [];

      const dlFetch = vi.fn(async (url: string, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (url.startsWith('https://api.github.com/')) {
          expect(headers.authorization).toBe('Bearer ghp_secret123');
          expect(headers.accept).toBe('application/octet-stream');
          return new Response(null, {
            status: 302,
            headers: { location: 'https://objects.githubusercontent.com/signed/mino.dmg' },
          });
        }
        expect(headers.authorization).toBeUndefined();
        return new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.byteLength) },
        });
      }) as unknown as typeof fetch;

      const res = await downloadUpdateAsset({
        dmgUrl: info.dmgUrl,
        dmgAssetApiUrl: info.dmgAssetApiUrl,
        githubToken: 'ghp_secret123',
        destPath,
        version: '0.2.2',
        minBytes: 100,
        fetchImpl: dlFetch,
        onProgress: (p) => progressPercents.push(p.percent),
      });

      expect(res.downloadedBytes).toBe(payload.byteLength);
      expect(readFileSync(destPath).equals(payload)).toBe(true);
      expect(progressPercents.length).toBeGreaterThanOrEqual(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    const script = buildMacSwapScript();
    expect(script).toContain('xattr -cr "$TARGET"');
    expect(script).toContain('open -n "$TARGET"');
    expect(script).toContain('BACKUP=');
  });
});
