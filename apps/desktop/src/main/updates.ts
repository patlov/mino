import { execFile, spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type {
  InstallUpdateResult,
  UpdateCheckResult,
  UpdateInstallProgress,
} from '../shared/ipc.js';
import { isValidGitHubRepoSlug } from './papercut.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_UPDATE_REPO = 'patlov/mino';

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '').split('+')[0] ?? '';
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Returns true strictly when `latest` is a higher SemVer version than `current`.
 */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return false;

  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  if (a.patch !== b.patch) return a.patch > b.patch;

  // Release without prerelease is newer than same version with prerelease (1.0.0 > 1.0.0-beta.1)
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return true;
  if (a.prerelease.length > 0 && b.prerelease.length === 0) return false;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const partA = a.prerelease[i];
    const partB = b.prerelease[i];
    if (partA === undefined) return false;
    if (partB === undefined) return true;
    if (partA === partB) continue;

    const numA = /^\d+$/.test(partA) ? Number(partA) : null;
    const numB = /^\d+$/.test(partB) ? Number(partB) : null;
    if (numA !== null && numB !== null) return numA > numB;
    if (numA !== null) return false;
    if (numB !== null) return true;
    return partA > partB;
  }

  return false;
}

export interface GitHubReleaseAsset {
  name?: string;
  url?: string;
  browser_download_url?: string;
}

export interface SelectedDmgAsset {
  name: string;
  browserDownloadUrl: string;
  apiUrl: string | null;
}

export function pickMacDmgAssetInfo(
  assets: readonly GitHubReleaseAsset[],
  arch: string = process.arch,
): SelectedDmgAsset | null {
  const dmgAssets = assets
    .filter(
      (a): a is { name: string; browser_download_url: string; url?: string } =>
        typeof a.name === 'string' &&
        a.name.toLowerCase().endsWith('.dmg') &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.startsWith('https://'),
    )
    .map((a) => ({
      name: a.name,
      browserDownloadUrl: a.browser_download_url,
      apiUrl:
        typeof a.url === 'string' && a.url.startsWith('https://') && isAllowedUpdateUrl(a.url)
          ? a.url
          : null,
    }));

  if (dmgAssets.length === 0) return null;

  const archNeedle = arch === 'arm64' ? /arm64|aarch64/i : /x64|x86_64|intel/i;
  const exactArch = dmgAssets.find((a) => archNeedle.test(a.name));
  if (exactArch) return exactArch;

  const universal = dmgAssets.find((a) => /universal/i.test(a.name));
  if (universal) return universal;

  // For x64 macOS builds, electron-builder often names the asset `Mino-0.1.0.dmg` (without arch suffix)
  if (arch !== 'arm64') {
    const nonArm = dmgAssets.find((a) => !/arm64|aarch64/i.test(a.name));
    if (nonArm) return nonArm;
  }

  return dmgAssets[0] ?? null;
}

export function pickMacDmgAsset(
  assets: readonly GitHubReleaseAsset[],
  arch: string = process.arch,
): string | null {
  return pickMacDmgAssetInfo(assets, arch)?.browserDownloadUrl ?? null;
}

export function pickChecksumAssetInfo(
  assets: readonly GitHubReleaseAsset[],
): SelectedDmgAsset | null {
  const checksumAssets = assets
    .filter(
      (a): a is { name: string; browser_download_url: string; url?: string } =>
        typeof a.name === 'string' &&
        (a.name.toLowerCase() === 'sha256sums.txt' || a.name.toLowerCase().endsWith('.sha256')) &&
        typeof a.browser_download_url === 'string' &&
        a.browser_download_url.startsWith('https://'),
    )
    .map((a) => ({
      name: a.name,
      browserDownloadUrl: a.browser_download_url,
      apiUrl:
        typeof a.url === 'string' && a.url.startsWith('https://') && isAllowedUpdateUrl(a.url)
          ? a.url
          : null,
    }));

  if (checksumAssets.length === 0) return null;

  const exact = checksumAssets.find((a) => a.name.toLowerCase() === 'sha256sums.txt');
  return exact ?? checksumAssets[0] ?? null;
}

export function isAllowedUpdateUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host.endsWith('.github.com') ||
      host === 'githubusercontent.com' ||
      host.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

/**
 * Extracts the enclosing macOS `.app` bundle path from `process.execPath`
 * (e.g. `/Applications/Mino.app/Contents/MacOS/Mino` -> `/Applications/Mino.app`).
 * Returns null for dev/unpacked Electron binaries inside `node_modules`.
 */
export function detectMacAppBundlePath(
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== 'darwin') return null;
  if (!execPath || execPath.includes('/node_modules/')) return null;
  const marker = '/Contents/MacOS/';
  const idx = execPath.indexOf(marker);
  if (idx <= 0) return null;
  const bundlePath = execPath.slice(0, idx);
  if (!bundlePath.endsWith('.app')) return null;
  return bundlePath;
}

export function cleanReleaseNotesPreview(raw: string): string | null {
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/[*_`~]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 400) : null;
}

export interface UpdateEtagCacheEntry {
  etag: string;
  result: UpdateCheckResult;
}

const defaultUpdateEtagCache = new Map<string, UpdateEtagCacheEntry>();

export interface CheckForUpdatesOptions {
  currentVersion: string;
  repo?: string;
  arch?: string;
  githubToken?: string | null;
  platform?: NodeJS.Platform;
  execPath?: string;
  fetchImpl?: typeof fetch;
  /**
   * Optional ETag cache for conditional `If-None-Match` requests (`304 Not Modified`).
   * Defaults to an in-memory cache for production calls; bypassed when a custom `fetchImpl`
   * is supplied without an explicit `etagCache` so unit tests stay isolated.
   */
  etagCache?: Map<string, UpdateEtagCacheEntry> | null;
}

function makeUpdateCacheKey(repo: string, arch: string, token: string): string {
  const tokenHash = token ? createHash('sha256').update(token).digest('hex').slice(0, 12) : 'anon';
  return `${repo.toLowerCase()}\0${arch}\0${tokenHash}`;
}

export async function checkForUpdates(options: CheckForUpdatesOptions): Promise<UpdateCheckResult> {
  const checkedAt = Date.now();
  const currentVersion = options.currentVersion.trim().replace(/^v/i, '') || '0.0.0';
  const candidateRepo = (options.repo ?? '').trim();
  const repo = isValidGitHubRepoSlug(candidateRepo) ? candidateRepo : DEFAULT_UPDATE_REPO;
  const arch = options.arch ?? process.arch;
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = options.githubToken?.trim() || '';
  const canInstallInApp = Boolean(
    detectMacAppBundlePath(
      options.execPath ?? process.execPath,
      options.platform ?? process.platform,
    ),
  );
  const etagCache =
    options.etagCache !== undefined
      ? options.etagCache
      : options.fetchImpl
        ? null
        : defaultUpdateEtagCache;
  const cacheKey = etagCache ? makeUpdateCacheKey(repo, arch, token) : '';
  const cachedEntry = etagCache ? etagCache.get(cacheKey) : undefined;

  try {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'user-agent': `Mino/${currentVersion}`,
    };
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }
    if (cachedEntry?.etag) {
      headers['if-none-match'] = cachedEntry.etag;
    }

    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      method: 'GET',
      signal: AbortSignal.timeout(8_000),
      headers,
    });

    if (res.status === 304 && cachedEntry) {
      const latestVersion = cachedEntry.result.latestVersion;
      const updateAvailable = latestVersion ? isNewerVersion(latestVersion, currentVersion) : false;
      return {
        ...cachedEntry.result,
        currentVersion,
        updateAvailable,
        canInstallInApp:
          canInstallInApp &&
          Boolean(cachedEntry.result.dmgUrl || cachedEntry.result.dmgAssetApiUrl),
        checkedAt,
        error: undefined,
      };
    }

    if (res.status === 404) {
      etagCache?.delete(cacheKey);
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: `https://github.com/${repo}/releases`,
        dmgUrl: null,
        dmgAssetApiUrl: null,
        dmgFileName: null,
        checksumUrl: null,
        checksumAssetApiUrl: null,
        canInstallInApp,
        releaseNotes: null,
        checkedAt,
      };
    }

    if (!res.ok) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: `https://github.com/${repo}/releases`,
        dmgUrl: null,
        dmgAssetApiUrl: null,
        dmgFileName: null,
        checksumUrl: null,
        checksumAssetApiUrl: null,
        canInstallInApp,
        releaseNotes: null,
        checkedAt,
        error: `GitHub returned HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string;
      assets?: GitHubReleaseAsset[];
    };

    const rawTag = typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
    const latestVersion = rawTag ? rawTag.replace(/^v/i, '') : null;
    const updateAvailable = latestVersion ? isNewerVersion(latestVersion, currentVersion) : false;
    const releaseUrl =
      typeof data.html_url === 'string' && isAllowedUpdateUrl(data.html_url)
        ? data.html_url
        : `https://github.com/${repo}/releases`;
    const assetInfo = Array.isArray(data.assets) ? pickMacDmgAssetInfo(data.assets, arch) : null;
    const dmgUrl =
      assetInfo && isAllowedUpdateUrl(assetInfo.browserDownloadUrl)
        ? assetInfo.browserDownloadUrl
        : null;
    const dmgAssetApiUrl = assetInfo?.apiUrl ?? null;
    const dmgFileName = assetInfo?.name ?? null;
    const checksumInfo = Array.isArray(data.assets) ? pickChecksumAssetInfo(data.assets) : null;
    const checksumUrl =
      checksumInfo && isAllowedUpdateUrl(checksumInfo.browserDownloadUrl)
        ? checksumInfo.browserDownloadUrl
        : null;
    const checksumAssetApiUrl = checksumInfo?.apiUrl ?? null;
    const releaseNotes = typeof data.body === 'string' ? cleanReleaseNotesPreview(data.body) : null;

    const result: UpdateCheckResult = {
      currentVersion,
      latestVersion,
      updateAvailable,
      releaseUrl,
      dmgUrl,
      dmgAssetApiUrl,
      dmgFileName,
      checksumUrl,
      checksumAssetApiUrl,
      canInstallInApp: canInstallInApp && Boolean(dmgUrl || dmgAssetApiUrl),
      releaseNotes,
      checkedAt,
    };

    const responseEtag = res.headers?.get('etag')?.trim();
    if (etagCache && responseEtag) {
      etagCache.set(cacheKey, { etag: responseEtag, result });
    }

    return result;
  } catch (err) {
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: `https://github.com/${repo}/releases`,
      dmgUrl: null,
      dmgAssetApiUrl: null,
      dmgFileName: null,
      checksumUrl: null,
      checksumAssetApiUrl: null,
      canInstallInApp,
      releaseNotes: null,
      checkedAt,
      error: err instanceof Error ? err.message : 'Unable to reach GitHub Releases',
    };
  }
}

export type UpdateCheckReason = 'startup' | 'poll' | 'focus' | 'resume' | 'online' | 'manual';

export interface BackgroundUpdateMonitorOptions {
  check: () => Promise<UpdateCheckResult>;
  onResult?: (result: UpdateCheckResult, reason: UpdateCheckReason) => void;
  onNewUpdateDiscovered?: (result: UpdateCheckResult) => void;
  startupDelayMs?: number;
  pollIntervalMs?: number;
  minEventIntervalMs?: number;
  now?: () => number;
}

export const DEFAULT_UPDATE_STARTUP_DELAY_MS = 4_000;
export const DEFAULT_UPDATE_POLL_INTERVAL_MS = 15 * 60 * 1000;
export const DEFAULT_UPDATE_EVENT_THROTTLE_MS = 5 * 60 * 1000;

/**
 * Periodically polls GitHub Releases in the background (with ETag 304 support),
 * checks on window focus / macOS sleep-resume (throttled), pushes results to the
 * renderer, and notifies once per newly discovered release version.
 */
export class BackgroundUpdateMonitor {
  private readonly checkFn: () => Promise<UpdateCheckResult>;
  private readonly onResult?: (result: UpdateCheckResult, reason: UpdateCheckReason) => void;
  private readonly onNewUpdateDiscovered?: (result: UpdateCheckResult) => void;
  private readonly startupDelayMs: number;
  private readonly pollIntervalMs: number;
  private readonly minEventIntervalMs: number;
  private readonly now: () => number;

  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<UpdateCheckResult> | null = null;
  private lastResult: UpdateCheckResult | null = null;
  private lastCheckedAt = 0;
  private lastNotifiedVersion: string | null = null;
  private stopped = false;

  constructor(options: BackgroundUpdateMonitorOptions) {
    this.checkFn = options.check;
    this.onResult = options.onResult;
    this.onNewUpdateDiscovered = options.onNewUpdateDiscovered;
    this.startupDelayMs = options.startupDelayMs ?? DEFAULT_UPDATE_STARTUP_DELAY_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_UPDATE_POLL_INTERVAL_MS;
    this.minEventIntervalMs = options.minEventIntervalMs ?? DEFAULT_UPDATE_EVENT_THROTTLE_MS;
    this.now = options.now ?? (() => Date.now());
  }

  start(): void {
    this.stopped = false;
    if (!this.startupTimer) {
      this.startupTimer = setTimeout(() => {
        this.startupTimer = null;
        if (!this.stopped) {
          void this.checkNow('startup');
        }
      }, this.startupDelayMs);
      this.startupTimer.unref?.();
    }
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => {
        if (!this.stopped) {
          void this.checkNow('poll');
        }
      }, this.pollIntervalMs);
      this.pollTimer.unref?.();
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  getLastResult(): UpdateCheckResult | null {
    return this.lastResult;
  }

  async checkNow(reason: UpdateCheckReason): Promise<UpdateCheckResult | null> {
    if (this.stopped) return this.lastResult;

    // Throttle noisy lifecycle events (focus, resume, online), while allowing manual & periodic polls through.
    const isThrottledEvent = reason === 'focus' || reason === 'resume' || reason === 'online';
    if (
      isThrottledEvent &&
      this.lastCheckedAt > 0 &&
      this.now() - this.lastCheckedAt < this.minEventIntervalMs
    ) {
      return this.lastResult;
    }

    if (this.inFlight) {
      return this.inFlight;
    }

    const promise = (async () => {
      const result = await this.checkFn();
      if (this.stopped) return result;
      this.lastCheckedAt = this.now();
      // Keep previous successful discovery if a transient background check fails offline.
      if (!result.error || reason === 'manual' || !this.lastResult) {
        this.lastResult = result;
      }
      this.onResult?.(result, reason);

      if (
        result.updateAvailable &&
        result.latestVersion &&
        result.latestVersion !== this.lastNotifiedVersion
      ) {
        this.lastNotifiedVersion = result.latestVersion;
        // Skip OS notification ping on manual checks (the user is already looking at the result).
        if (reason !== 'manual') {
          this.onNewUpdateDiscovered?.(result);
        }
      }

      return result;
    })();

    this.inFlight = promise;
    try {
      return await promise;
    } finally {
      if (this.inFlight === promise) {
        this.inFlight = null;
      }
    }
  }
}

/**
 * Parses standard `shasum -a 256` / `sha256sum` output (`<64-hex>  <filename>` or `<64-hex> *<filename>`),
 * normalizing filenames via `basename` and lowercasing 64-char hex digests.
 */
export function parseSha256Sums(text: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const hash = match[1]?.toLowerCase();
    const rawFile = match[2]?.trim();
    if (!hash || !rawFile) continue;
    const fileName = basename(rawFile.replace(/\\/g, '/'));
    if (fileName) {
      result.set(fileName, hash);
    }
  }
  return result;
}

/**
 * Streams a file through SHA-256 and returns the lowercase 64-char hex digest.
 */
export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve(hash.digest('hex').toLowerCase());
    });
  });
}

export interface VerifyUpdateChecksumOptions {
  filePath: string;
  fileName: string;
  checksumUrl: string | null;
  checksumAssetApiUrl?: string | null;
  githubToken?: string | null;
  version: string;
  fetchImpl?: typeof fetch;
}

export interface VerifyUpdateChecksumResult {
  verified: boolean;
  expectedHash?: string;
  actualHash?: string;
  error?: string;
}

export async function verifyUpdateChecksum(
  options: VerifyUpdateChecksumOptions,
): Promise<VerifyUpdateChecksumResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = options.githubToken?.trim() || '';

  try {
    let response: Response;
    if (token && options.checksumAssetApiUrl && isAllowedUpdateUrl(options.checksumAssetApiUrl)) {
      // GitHub private release assets must be requested via the API URL with Accept: application/octet-stream.
      // Use manual redirects so the Authorization header is NEVER leaked to the pre-signed S3 redirect URL.
      const apiRes = await fetchImpl(options.checksumAssetApiUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
        headers: {
          accept: 'application/octet-stream',
          authorization: `Bearer ${token}`,
          'user-agent': `Mino/${options.version}`,
        },
      });
      if (apiRes.status >= 300 && apiRes.status < 400) {
        const location = apiRes.headers.get('location');
        if (!location?.startsWith('https://')) {
          return {
            verified: false,
            error: 'GitHub returned an invalid redirect URL for the checksum asset.',
          };
        }
        response = await fetchImpl(location, {
          method: 'GET',
          signal: AbortSignal.timeout(30_000),
          headers: { 'user-agent': `Mino/${options.version}` },
        });
      } else {
        response = apiRes;
      }
    } else if (options.checksumUrl && isAllowedUpdateUrl(options.checksumUrl)) {
      response = await fetchImpl(options.checksumUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(30_000),
        headers: { 'user-agent': `Mino/${options.version}` },
      });
    } else {
      return {
        verified: false,
        error: 'No valid GitHub SHA-256 checksum URL found for this release.',
      };
    }

    if (!response.ok) {
      return {
        verified: false,
        error: `Failed to download SHA-256 checksums (HTTP ${response.status}).`,
      };
    }

    const checksumText = await response.text();
    const sums = parseSha256Sums(checksumText);
    const normalizedFileName = options.fileName
      ? basename(options.fileName.trim().replace(/\\/g, '/'))
      : '';

    let expectedHash: string | undefined;
    if (normalizedFileName) {
      expectedHash = sums.get(normalizedFileName);
    } else {
      const dmgEntries = [...sums.entries()].filter(([name]) =>
        name.toLowerCase().endsWith('.dmg'),
      );
      if (dmgEntries.length === 1) {
        expectedHash = dmgEntries[0]?.[1];
      }
    }

    if (!expectedHash) {
      return {
        verified: false,
        error: normalizedFileName
          ? `SHA-256 checksum entry not found for ${normalizedFileName}.`
          : 'SHA-256 checksum file does not contain a matching .dmg entry.',
      };
    }

    const actualHash = await computeFileSha256(options.filePath);
    const expectedBuf = Buffer.from(expectedHash, 'hex');
    const actualBuf = Buffer.from(actualHash, 'hex');
    const matches =
      expectedBuf.length === 32 &&
      actualBuf.length === 32 &&
      timingSafeEqual(expectedBuf, actualBuf);

    if (!matches) {
      return {
        verified: false,
        expectedHash,
        actualHash,
        error: `SHA-256 checksum mismatch for ${normalizedFileName || basename(options.filePath)} (expected ${expectedHash.slice(0, 12)}…, got ${actualHash.slice(0, 12)}…).`,
      };
    }

    return {
      verified: true,
      expectedHash,
      actualHash,
    };
  } catch (err) {
    return {
      verified: false,
      error:
        err instanceof Error
          ? `Failed to verify SHA-256 checksum: ${err.message}`
          : 'Failed to verify SHA-256 checksum.',
    };
  }
}

export async function downloadUpdateAsset(options: {
  dmgUrl: string | null;
  dmgAssetApiUrl?: string | null;
  githubToken?: string | null;
  destPath: string;
  version: string;
  minBytes?: number;
  fetchImpl?: typeof fetch;
  onProgress?: (progress: UpdateInstallProgress) => void;
}): Promise<{ downloadedBytes: number }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = options.githubToken?.trim() || '';
  const minBytes = options.minBytes ?? 1_000_000;

  let response: Response;
  if (token && options.dmgAssetApiUrl && isAllowedUpdateUrl(options.dmgAssetApiUrl)) {
    // GitHub private release assets must be requested via the API URL with Accept: application/octet-stream.
    // Use manual redirects so the Authorization header is NEVER leaked to the pre-signed S3 redirect URL.
    const apiRes = await fetchImpl(options.dmgAssetApiUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(120_000),
      headers: {
        accept: 'application/octet-stream',
        authorization: `Bearer ${token}`,
        'user-agent': `Mino/${options.version}`,
      },
    });
    if (apiRes.status >= 300 && apiRes.status < 400) {
      const location = apiRes.headers.get('location');
      if (!location?.startsWith('https://')) {
        throw new Error('GitHub returned an invalid redirect URL for the update asset.');
      }
      response = await fetchImpl(location, {
        method: 'GET',
        signal: AbortSignal.timeout(300_000),
        headers: { 'user-agent': `Mino/${options.version}` },
      });
    } else {
      response = apiRes;
    }
  } else if (options.dmgUrl && isAllowedUpdateUrl(options.dmgUrl)) {
    response = await fetchImpl(options.dmgUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(300_000),
      headers: { 'user-agent': `Mino/${options.version}` },
    });
  } else {
    throw new Error('No valid GitHub .dmg download URL found for this release.');
  }

  if (!response.ok || !response.body) {
    throw new Error(`Failed to download update (HTTP ${response.status}).`);
  }

  const totalHeader = Number(response.headers.get('content-length') ?? '0');
  const totalBytes = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : undefined;
  let downloadedBytes = 0;
  let lastReportedPct = -1;

  const reader = response.body.getReader();
  const out = createWriteStream(options.destPath);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        downloadedBytes += value.byteLength;
        if (!out.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => out.once('drain', resolve));
        }
        const percent = totalBytes
          ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
          : 50;
        if (percent !== lastReportedPct) {
          lastReportedPct = percent;
          options.onProgress?.({
            stage: 'downloading',
            version: options.version,
            percent,
            downloadedBytes,
            totalBytes,
            message: totalBytes
              ? `Downloading v${options.version} (${percent}%)…`
              : `Downloading v${options.version}…`,
          });
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve());
      out.once('error', reject);
    });
  } catch (err) {
    out.destroy();
    throw err;
  }

  if (downloadedBytes < minBytes) {
    throw new Error('Downloaded update file looks incomplete or invalid.');
  }

  return { downloadedBytes };
}

export function buildMacSwapScript(): string {
  return `#!/bin/bash
set -e
TARGET="$1"
STAGED="$2"
PID="$3"
WORKDIR="$4"
BACKUP="\${TARGET}.old.$$"

for _ in $(seq 1 80); do
  if ! kill -0 "$PID" 2>/dev/null; then
    break
  fi
  sleep 0.25
done

if [ -d "$TARGET" ]; then
  mv "$TARGET" "$BACKUP"
fi

if mv "$STAGED" "$TARGET"; then
  rm -rf "$BACKUP"
else
  if [ -d "$BACKUP" ]; then
    mv "$BACKUP" "$TARGET"
  fi
  exit 1
fi

xattr -cr "$TARGET" 2>/dev/null || true
open -n "$TARGET"
rm -rf "$WORKDIR"
`;
}

export interface InstallMacUpdateOptions {
  update: UpdateCheckResult;
  githubToken?: string | null;
  execPath?: string;
  platform?: NodeJS.Platform;
  pid?: number;
  fetchImpl?: typeof fetch;
  onProgress?: (progress: UpdateInstallProgress) => void;
  onRelaunchQuit: () => void;
}

/**
 * Downloads the macOS `.dmg` from GitHub Releases, mounts it silently, stages the `.app`
 * with quarantine stripped, spawns an atomic swap-and-relaunch script, and quits the app.
 * Works on unsigned builds without requiring an Apple Developer account.
 */
export async function installMacDmgUpdate(
  options: InstallMacUpdateOptions,
): Promise<InstallUpdateResult> {
  const version = options.update.latestVersion ?? 'latest';
  const targetAppPath = detectMacAppBundlePath(
    options.execPath ?? process.execPath,
    options.platform ?? process.platform,
  );
  if (!targetAppPath) {
    const error =
      'In-app install only works from an installed macOS .app bundle (e.g. /Applications/Mino.app).';
    options.onProgress?.({ stage: 'error', version, percent: 0, error });
    return { ok: false, error };
  }

  try {
    accessSync(dirname(targetAppPath), constants.W_OK);
  } catch {
    const error = `Cannot write to ${dirname(targetAppPath)}. Move Mino.app to a writable Applications folder or download manually.`;
    options.onProgress?.({ stage: 'error', version, percent: 0, error });
    return { ok: false, error };
  }

  const workDir = mkdtempSync(join(tmpdir(), 'mino-update-'));
  const dmgPath = join(workDir, `Mino-${version}.dmg`);
  const mountDir = join(workDir, 'mount');
  const stagedAppPath = join(workDir, 'Mino.app');
  let mounted = false;

  try {
    options.onProgress?.({
      stage: 'downloading',
      version,
      percent: 1,
      message: `Downloading Mino v${version}…`,
    });

    await downloadUpdateAsset({
      dmgUrl: options.update.dmgUrl,
      dmgAssetApiUrl: options.update.dmgAssetApiUrl,
      githubToken: options.githubToken,
      destPath: dmgPath,
      version,
      fetchImpl: options.fetchImpl,
      onProgress: options.onProgress,
    });

    if (options.update.checksumUrl || options.update.checksumAssetApiUrl) {
      options.onProgress?.({
        stage: 'mounting',
        version,
        percent: 100,
        message: 'Verifying SHA-256 checksum…',
      });

      let dmgFileName = options.update.dmgFileName?.trim() || '';
      if (!dmgFileName && options.update.dmgUrl) {
        try {
          dmgFileName = decodeURIComponent(basename(new URL(options.update.dmgUrl).pathname));
        } catch {
          dmgFileName = '';
        }
      }

      const check = await verifyUpdateChecksum({
        filePath: dmgPath,
        fileName: dmgFileName,
        checksumUrl: options.update.checksumUrl ?? null,
        checksumAssetApiUrl: options.update.checksumAssetApiUrl ?? null,
        githubToken: options.githubToken,
        version,
        fetchImpl: options.fetchImpl,
      });

      if (!check.verified) {
        throw new Error(check.error ?? 'SHA-256 checksum verification failed.');
      }
    }

    options.onProgress?.({
      stage: 'mounting',
      version,
      percent: 100,
      message: 'Verifying macOS disk image…',
    });

    await execFileAsync('hdiutil', [
      'attach',
      dmgPath,
      '-nobrowse',
      '-readonly',
      '-mountpoint',
      mountDir,
    ]);
    mounted = true;

    const entries = readdirSync(mountDir);
    const appEntry =
      entries.find((e) => e.toLowerCase() === 'mino.app') ??
      entries.find((e) => e.endsWith('.app'));
    if (!appEntry) {
      throw new Error('Could not find Mino.app inside the downloaded .dmg.');
    }

    const sourceAppPath = join(mountDir, appEntry);
    if (!existsSync(join(sourceAppPath, 'Contents', 'Info.plist'))) {
      throw new Error('Downloaded .app bundle is missing Contents/Info.plist.');
    }

    options.onProgress?.({
      stage: 'installing',
      version,
      percent: 100,
      message: 'Preparing new version…',
    });

    await execFileAsync('ditto', [sourceAppPath, stagedAppPath]);
    await execFileAsync('hdiutil', ['detach', mountDir, '-force']).catch(() => {});
    mounted = false;

    await execFileAsync('xattr', ['-cr', stagedAppPath]).catch(() => {});

    // Verify staged bundle exists and looks complete before scheduling swap
    if (!statSync(join(stagedAppPath, 'Contents', 'Info.plist')).isFile()) {
      throw new Error('Staged application copy failed verification.');
    }

    const scriptPath = join(workDir, 'apply-update.sh');
    writeFileSync(scriptPath, buildMacSwapScript(), 'utf8');
    chmodSync(scriptPath, 0o700);

    options.onProgress?.({
      stage: 'relaunching',
      version,
      percent: 100,
      message: `Restarting into Mino v${version}…`,
    });

    const child = spawn(
      '/bin/bash',
      [scriptPath, targetAppPath, stagedAppPath, String(options.pid ?? process.pid), workDir],
      {
        detached: true,
        stdio: 'ignore',
      },
    );
    child.unref();

    // Give IPC a beat to deliver the 'relaunching' state before quitting cleanly
    setTimeout(() => {
      options.onRelaunchQuit();
    }, 250);

    return { ok: true, relaunching: true };
  } catch (err) {
    if (mounted) {
      await execFileAsync('hdiutil', ['detach', mountDir, '-force']).catch(() => {});
    }
    rmSync(workDir, { recursive: true, force: true });
    const error = err instanceof Error ? err.message : 'Update installation failed.';
    options.onProgress?.({ stage: 'error', version, percent: 0, error });
    return { ok: false, error };
  }
}
