import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  BackgroundUpdateMonitor,
  buildMacSwapScript,
  checkForUpdates,
  computeFileSha256,
  detectMacAppBundlePath,
  downloadUpdateAsset,
  isAllowedUpdateUrl,
  isNewerVersion,
  parseSha256Sums,
  pickChecksumAssetInfo,
  pickMacDmgAsset,
  type UpdateEtagCacheEntry,
  verifyUpdateChecksum,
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

  it('parses standard shasum/sha256sum outputs with binary markers, paths, and ignores invalid lines', () => {
    const hashA = 'A'.repeat(64);
    const hashB = '0123456789abcdef'.repeat(4);
    const hashC = 'fedcba9876543210'.repeat(4);
    const raw = [
      '# generated by shasum -a 256',
      '',
      `${hashA}  Mino-0.3.1-arm64.dmg`,
      `${hashB} *Mino-0.3.1-x64.dmg`,
      `${hashC}  apps/desktop/dist/Mino-0.3.1-universal.dmg`,
      'not-a-valid-hash  broken.dmg',
      `${'b'.repeat(63)}  too-short.dmg`,
      `${'c'.repeat(65)}  too-long.dmg`,
      '   ',
    ].join('\n');

    const parsed = parseSha256Sums(raw);
    expect(parsed.size).toBe(3);
    expect(parsed.get('Mino-0.3.1-arm64.dmg')).toBe(hashA.toLowerCase());
    expect(parsed.get('Mino-0.3.1-x64.dmg')).toBe(hashB);
    expect(parsed.get('Mino-0.3.1-universal.dmg')).toBe(hashC);
    expect(parsed.has('broken.dmg')).toBe(false);
    expect(parsed.has('too-short.dmg')).toBe(false);
    expect(parsed.has('too-long.dmg')).toBe(false);
  });

  it('extracts dmgFileName, checksumUrl, and checksumAssetApiUrl from GitHub Releases', async () => {
    const releaseFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v0.3.1',
            html_url: 'https://github.com/patlov/mino/releases/tag/v0.3.1',
            assets: [
              {
                name: 'Mino-0.3.1-arm64.dmg',
                url: 'https://api.github.com/repos/patlov/mino/releases/assets/1001',
                browser_download_url:
                  'https://github.com/patlov/mino/releases/download/v0.3.1/Mino-0.3.1-arm64.dmg',
              },
              {
                name: 'SHA256SUMS.txt',
                url: 'https://api.github.com/repos/patlov/mino/releases/assets/1002',
                browser_download_url:
                  'https://github.com/patlov/mino/releases/download/v0.3.1/SHA256SUMS.txt',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    ) as unknown as typeof fetch;

    const info = await checkForUpdates({
      currentVersion: '0.3.0',
      repo: 'patlov/mino',
      arch: 'arm64',
      fetchImpl: releaseFetch,
    });

    expect(info.dmgFileName).toBe('Mino-0.3.1-arm64.dmg');
    expect(info.checksumUrl).toBe(
      'https://github.com/patlov/mino/releases/download/v0.3.1/SHA256SUMS.txt',
    );
    expect(info.checksumAssetApiUrl).toBe(
      'https://api.github.com/repos/patlov/mino/releases/assets/1002',
    );

    const fallbackChecksum = pickChecksumAssetInfo([
      {
        name: 'Mino-0.3.1-arm64.dmg.sha256',
        url: 'https://api.github.com/repos/patlov/mino/releases/assets/1003',
        browser_download_url:
          'https://github.com/patlov/mino/releases/download/v0.3.1/Mino-0.3.1-arm64.dmg.sha256',
      },
    ]);
    expect(fallbackChecksum?.name).toBe('Mino-0.3.1-arm64.dmg.sha256');
  });

  it('verifies valid DMG checksums, rejects 1-byte tampering, rejects missing entries, and handles private 302 redirects without leaking auth', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'mino-sha256-test-'));
    try {
      const dmgBytes = Buffer.from('MINO-SIGNED-DMG-PAYLOAD-0123456789'.repeat(32));
      const validHash = createHash('sha256').update(dmgBytes).digest('hex');
      const dmgPath = join(tmp, 'Mino-0.3.1-arm64.dmg');
      writeFileSync(dmgPath, dmgBytes);

      expect(await computeFileSha256(dmgPath)).toBe(validHash);

      const checksumText = `${validHash}  Mino-0.3.1-arm64.dmg\n`;
      const publicChecksumUrl =
        'https://github.com/patlov/mino/releases/download/v0.3.1/SHA256SUMS.txt';

      // 1. Valid .dmg + matching SHA256SUMS.txt -> verified: true
      const validFetch = vi.fn(
        async () => new Response(checksumText, { status: 200 }),
      ) as unknown as typeof fetch;

      const validResult = await verifyUpdateChecksum({
        filePath: dmgPath,
        fileName: 'Mino-0.3.1-arm64.dmg',
        checksumUrl: publicChecksumUrl,
        version: '0.3.1',
        fetchImpl: validFetch,
      });
      expect(validResult).toEqual({
        verified: true,
        expectedHash: validHash,
        actualHash: validHash,
      });

      // Fallback to single .dmg entry when fileName is not passed
      const fallbackResult = await verifyUpdateChecksum({
        filePath: dmgPath,
        fileName: '',
        checksumUrl: publicChecksumUrl,
        version: '0.3.1',
        fetchImpl: validFetch,
      });
      expect(fallbackResult.verified).toBe(true);

      // 2. Tampered .dmg (1 byte changed) -> verified: false with checksum mismatch error
      const tamperedBytes = Buffer.from(dmgBytes);
      tamperedBytes[0] = (tamperedBytes[0] ?? 0) ^ 0x01;
      const tamperedPath = join(tmp, 'Mino-0.3.1-arm64-tampered.dmg');
      writeFileSync(tamperedPath, tamperedBytes);

      const tamperedResult = await verifyUpdateChecksum({
        filePath: tamperedPath,
        fileName: 'Mino-0.3.1-arm64.dmg',
        checksumUrl: publicChecksumUrl,
        version: '0.3.1',
        fetchImpl: validFetch,
      });
      expect(tamperedResult.verified).toBe(false);
      expect(tamperedResult.expectedHash).toBe(validHash);
      expect(tamperedResult.actualHash).not.toBe(validHash);
      expect(tamperedResult.error).toMatch(/checksum mismatch/i);

      // 3. Missing filename in SHA256SUMS.txt -> verified: false
      const missingResult = await verifyUpdateChecksum({
        filePath: dmgPath,
        fileName: 'Mino-0.3.1-x64.dmg',
        checksumUrl: publicChecksumUrl,
        version: '0.3.1',
        fetchImpl: validFetch,
      });
      expect(missingResult.verified).toBe(false);
      expect(missingResult.error).toContain('Mino-0.3.1-x64.dmg');

      // 4. Private repo checksumAssetApiUrl 302 redirect -> Authorization only on api.github.com, never on S3
      const privateFetch = vi.fn(async (url: string, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (url.startsWith('https://api.github.com/')) {
          expect(init?.redirect).toBe('manual');
          expect(headers.authorization).toBe('Bearer ghp_private_token');
          expect(headers.accept).toBe('application/octet-stream');
          return new Response(null, {
            status: 302,
            headers: { location: 'https://objects.githubusercontent.com/signed/SHA256SUMS.txt' },
          });
        }
        expect(url).toBe('https://objects.githubusercontent.com/signed/SHA256SUMS.txt');
        expect(headers.authorization).toBeUndefined();
        return new Response(checksumText, { status: 200 });
      }) as unknown as typeof fetch;

      const privateResult = await verifyUpdateChecksum({
        filePath: dmgPath,
        fileName: 'Mino-0.3.1-arm64.dmg',
        checksumUrl: publicChecksumUrl,
        checksumAssetApiUrl: 'https://api.github.com/repos/patlov/mino/releases/assets/1002',
        githubToken: 'ghp_private_token',
        version: '0.3.1',
        fetchImpl: privateFetch,
      });
      expect(privateResult.verified).toBe(true);
      expect(privateFetch).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('uses ETag If-None-Match conditional caching and reuses cached release data on 304 Not Modified', async () => {
    const etagCache = new Map<string, UpdateEtagCacheEntry>();
    let callCount = 0;

    const conditionalFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      callCount += 1;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (callCount === 1) {
        expect(headers['if-none-match']).toBeUndefined();
        return new Response(
          JSON.stringify({
            tag_name: 'v0.4.1',
            html_url: 'https://github.com/patlov/mino/releases/tag/v0.4.1',
            body: 'Background update checks',
            assets: [
              {
                name: 'Mino-0.4.1-arm64.dmg',
                browser_download_url:
                  'https://github.com/patlov/mino/releases/download/v0.4.1/Mino-0.4.1-arm64.dmg',
              },
            ],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json', etag: 'W/"rel-041"' },
          },
        );
      }
      if (callCount === 2) {
        expect(headers['if-none-match']).toBe('W/"rel-041"');
        return new Response(null, { status: 304 });
      }
      expect(headers['if-none-match']).toBe('W/"rel-041"');
      return new Response(
        JSON.stringify({
          tag_name: 'v0.4.2',
          html_url: 'https://github.com/patlov/mino/releases/tag/v0.4.2',
          assets: [
            {
              name: 'Mino-0.4.2-arm64.dmg',
              browser_download_url:
                'https://github.com/patlov/mino/releases/download/v0.4.2/Mino-0.4.2-arm64.dmg',
            },
          ],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json', etag: 'W/"rel-042"' },
        },
      );
    }) as unknown as typeof fetch;

    const first = await checkForUpdates({
      currentVersion: '0.4.0',
      repo: 'patlov/mino',
      arch: 'arm64',
      fetchImpl: conditionalFetch,
      etagCache,
    });
    expect(first.updateAvailable).toBe(true);
    expect(first.latestVersion).toBe('0.4.1');

    // Second check hits 304 and returns cached release data without error.
    const second = await checkForUpdates({
      currentVersion: '0.4.0',
      repo: 'patlov/mino',
      arch: 'arm64',
      fetchImpl: conditionalFetch,
      etagCache,
    });
    expect(second.updateAvailable).toBe(true);
    expect(second.latestVersion).toBe('0.4.1');
    expect(second.dmgUrl).toContain('Mino-0.4.1-arm64.dmg');
    expect(second.error).toBeUndefined();

    // Third check gets 200 with newer release and updates cache.
    const third = await checkForUpdates({
      currentVersion: '0.4.1',
      repo: 'patlov/mino',
      arch: 'arm64',
      fetchImpl: conditionalFetch,
      etagCache,
    });
    expect(third.updateAvailable).toBe(true);
    expect(third.latestVersion).toBe('0.4.2');
    expect(conditionalFetch).toHaveBeenCalledTimes(3);
  });

  it('BackgroundUpdateMonitor notifies once per release, throttles focus/resume, and preserves last result offline', async () => {
    let nowMs = 1_000_000;
    let mockLatest: string | null = '0.4.1';
    let mockError: string | undefined;

    const checkSpy = vi.fn(async () => ({
      currentVersion: '0.4.0',
      latestVersion: mockError ? null : mockLatest,
      updateAvailable: !mockError && mockLatest !== null && isNewerVersion(mockLatest, '0.4.0'),
      releaseUrl: 'https://github.com/patlov/mino/releases',
      dmgUrl: mockError
        ? null
        : `https://github.com/patlov/mino/releases/download/v${mockLatest}/Mino-${mockLatest}-arm64.dmg`,
      canInstallInApp: true,
      releaseNotes: null,
      checkedAt: nowMs,
      ...(mockError ? { error: mockError } : {}),
    }));

    const onResult = vi.fn();
    const onNewUpdateDiscovered = vi.fn();

    const monitor = new BackgroundUpdateMonitor({
      check: checkSpy,
      onResult,
      onNewUpdateDiscovered,
      minEventIntervalMs: 300_000,
      now: () => nowMs,
    });

    // 1. Startup discovers v0.4.1 -> notifies once.
    await monitor.checkNow('startup');
    expect(checkSpy).toHaveBeenCalledTimes(1);
    expect(onNewUpdateDiscovered).toHaveBeenCalledTimes(1);
    expect(onNewUpdateDiscovered.mock.calls[0]?.[0]?.latestVersion).toBe('0.4.1');

    // 2. Focus 10 seconds later is throttled (no network call).
    nowMs += 10_000;
    await monitor.checkNow('focus');
    expect(checkSpy).toHaveBeenCalledTimes(1);

    // 3. Periodic poll runs and finds same v0.4.1 -> does NOT notify again.
    nowMs += 60_000;
    await monitor.checkNow('poll');
    expect(checkSpy).toHaveBeenCalledTimes(2);
    expect(onNewUpdateDiscovered).toHaveBeenCalledTimes(1);

    // 4. Transient offline error preserves last successful update result.
    mockError = 'network down';
    nowMs += 400_000;
    await monitor.checkNow('resume');
    expect(checkSpy).toHaveBeenCalledTimes(3);
    expect(monitor.getLastResult()?.latestVersion).toBe('0.4.1');

    // 5. Newer release v0.4.2 ships -> notifies once for v0.4.2.
    mockError = undefined;
    mockLatest = '0.4.2';
    nowMs += 400_000;
    await monitor.checkNow('focus');
    expect(checkSpy).toHaveBeenCalledTimes(4);
    expect(onNewUpdateDiscovered).toHaveBeenCalledTimes(2);
    expect(onNewUpdateDiscovered.mock.calls[1]?.[0]?.latestVersion).toBe('0.4.2');

    // 6. Manual check discovering v0.4.3 does NOT fire a duplicate OS ping.
    mockLatest = '0.4.3';
    await monitor.checkNow('manual');
    expect(onNewUpdateDiscovered).toHaveBeenCalledTimes(2);
    // Subsequent background poll for v0.4.3 also stays quiet because manual check already surfaced it.
    await monitor.checkNow('poll');
    expect(onNewUpdateDiscovered).toHaveBeenCalledTimes(2);
  });
});
