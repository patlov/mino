import type { UpdateCheckResult } from '../shared/ipc.js';
import { isValidGitHubRepoSlug } from './papercut.js';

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
  browser_download_url?: string;
}

export function pickMacDmgAsset(
  assets: readonly GitHubReleaseAsset[],
  arch: string = process.arch,
): string | null {
  const dmgAssets = assets.filter(
    (a): a is { name: string; browser_download_url: string } =>
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.dmg') &&
      typeof a.browser_download_url === 'string' &&
      a.browser_download_url.startsWith('https://'),
  );
  if (dmgAssets.length === 0) return null;

  const archNeedle = arch === 'arm64' ? /arm64|aarch64/i : /x64|x86_64|intel/i;
  const exactArch = dmgAssets.find((a) => archNeedle.test(a.name));
  if (exactArch) return exactArch.browser_download_url;

  const universal = dmgAssets.find((a) => /universal/i.test(a.name));
  if (universal) return universal.browser_download_url;

  // For x64 macOS builds, electron-builder often names the asset `Mino-0.1.0.dmg` (without arch suffix)
  if (arch !== 'arm64') {
    const nonArm = dmgAssets.find((a) => !/arm64|aarch64/i.test(a.name));
    if (nonArm) return nonArm.browser_download_url;
  }

  return dmgAssets[0]?.browser_download_url ?? null;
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

export interface CheckForUpdatesOptions {
  currentVersion: string;
  repo?: string;
  arch?: string;
  fetchImpl?: typeof fetch;
}

export async function checkForUpdates(options: CheckForUpdatesOptions): Promise<UpdateCheckResult> {
  const checkedAt = Date.now();
  const currentVersion = options.currentVersion.trim().replace(/^v/i, '') || '0.0.0';
  const candidateRepo = (options.repo ?? '').trim();
  const repo = isValidGitHubRepoSlug(candidateRepo) ? candidateRepo : DEFAULT_UPDATE_REPO;
  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      method: 'GET',
      signal: AbortSignal.timeout(8_000),
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': `Mino/${currentVersion}`,
      },
    });

    if (res.status === 404) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: `https://github.com/${repo}/releases`,
        dmgUrl: null,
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
    const dmgUrl = Array.isArray(data.assets) ? pickMacDmgAsset(data.assets, options.arch) : null;
    const releaseNotes =
      typeof data.body === 'string' && data.body.trim().length > 0
        ? data.body.trim().slice(0, 600)
        : null;

    return {
      currentVersion,
      latestVersion,
      updateAvailable,
      releaseUrl,
      dmgUrl: dmgUrl && isAllowedUpdateUrl(dmgUrl) ? dmgUrl : null,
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
      releaseNotes: null,
      checkedAt,
      error: err instanceof Error ? err.message : 'Unable to reach GitHub Releases',
    };
  }
}
