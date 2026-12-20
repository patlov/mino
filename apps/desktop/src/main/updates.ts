import { execFile, spawn } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  constants,
  createWriteStream,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

export interface CheckForUpdatesOptions {
  currentVersion: string;
  repo?: string;
  arch?: string;
  githubToken?: string | null;
  platform?: NodeJS.Platform;
  execPath?: string;
  fetchImpl?: typeof fetch;
}

export async function checkForUpdates(options: CheckForUpdatesOptions): Promise<UpdateCheckResult> {
  const checkedAt = Date.now();
  const currentVersion = options.currentVersion.trim().replace(/^v/i, '') || '0.0.0';
  const candidateRepo = (options.repo ?? '').trim();
  const repo = isValidGitHubRepoSlug(candidateRepo) ? candidateRepo : DEFAULT_UPDATE_REPO;
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = options.githubToken?.trim() || '';
  const canInstallInApp = Boolean(
    detectMacAppBundlePath(
      options.execPath ?? process.execPath,
      options.platform ?? process.platform,
    ),
  );

  try {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'user-agent': `Mino/${currentVersion}`,
    };
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }

    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      method: 'GET',
      signal: AbortSignal.timeout(8_000),
      headers,
    });

    if (res.status === 404) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: `https://github.com/${repo}/releases`,
        dmgUrl: null,
        dmgAssetApiUrl: null,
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
    const assetInfo = Array.isArray(data.assets)
      ? pickMacDmgAssetInfo(data.assets, options.arch)
      : null;
    const dmgUrl =
      assetInfo && isAllowedUpdateUrl(assetInfo.browserDownloadUrl)
        ? assetInfo.browserDownloadUrl
        : null;
    const dmgAssetApiUrl = assetInfo?.apiUrl ?? null;
    const releaseNotes = typeof data.body === 'string' ? cleanReleaseNotesPreview(data.body) : null;

    return {
      currentVersion,
      latestVersion,
      updateAvailable,
      releaseUrl,
      dmgUrl,
      dmgAssetApiUrl,
      canInstallInApp: canInstallInApp && Boolean(dmgUrl || dmgAssetApiUrl),
      releaseNotes,
      checkedAt,
    };
  } catch (err) {
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: `https://github.com/${repo}/releases`,
      dmgUrl: null,
      dmgAssetApiUrl: null,
      canInstallInApp,
      releaseNotes: null,
      checkedAt,
      error: err instanceof Error ? err.message : 'Unable to reach GitHub Releases',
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
