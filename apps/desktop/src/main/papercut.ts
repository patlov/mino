import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import type { PaperCutContext, SubmitPaperCutInput, SubmitPaperCutResult } from '../shared/ipc.js';

const REPO_SLUG_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function isValidGitHubRepoSlug(repo: string): boolean {
  const trimmed = repo.trim();
  if (!REPO_SLUG_REGEX.test(trimmed)) return false;
  const [owner, name] = trimmed.split('/');
  if (!owner || !name) return false;
  if (owner === '.' || owner === '..' || name === '.' || name === '..') return false;
  return true;
}

export function formatPaperCutIssueBody(input: {
  description: string;
  appVersion: string;
  electronVersion: string;
  osInfo: string;
  screenshotPath?: string;
}): string {
  const lines = [
    '## Paper Cut',
    input.description.trim() || '_No additional description provided._',
    '',
    '## Environment',
    `- **App version:** Stack Mail ${input.appVersion}`,
    `- **Electron:** ${input.electronVersion}`,
    `- **OS:** ${input.osInfo}`,
  ];
  if (input.screenshotPath) {
    lines.push(
      '',
      '## Screenshot',
      `_(Optional screenshot saved locally at \`${input.screenshotPath}\` — attach if desired; no mail content was included automatically.)_`,
    );
  }
  return lines.join('\n');
}

export function buildGitHubNewIssueUrl(repo: string, title: string, body: string): string {
  const cleanRepo = repo.trim();
  const params = new URLSearchParams({
    title: title.trim() || 'Paper cut report',
    body,
    labels: 'paper-cut',
  });
  return `https://github.com/${cleanRepo}/issues/new?${params.toString()}`;
}

export function buildPaperCutContext(opts: {
  appVersion: string;
  electronVersion: string;
  repo: string;
  screenshotDataUrl: string | null;
}): PaperCutContext {
  return {
    appVersion: opts.appVersion,
    electronVersion: opts.electronVersion,
    osInfo: `${process.platform} ${os.release()} (${process.arch})`,
    repo: opts.repo,
    screenshotDataUrl: opts.screenshotDataUrl,
  };
}

export async function submitPaperCut(
  input: SubmitPaperCutInput,
  deps: {
    openExternal: (url: string) => Promise<void>;
    githubToken?: string | null;
    fetchImpl?: typeof fetch;
    tempDir?: string;
  },
): Promise<SubmitPaperCutResult> {
  const repo = input.repo.trim();
  if (!isValidGitHubRepoSlug(repo)) {
    return {
      ok: false,
      error: 'Enter a valid GitHub repository (owner/repo) to open a paper-cut issue.',
    };
  }

  let screenshotPath: string | undefined;
  if (input.includeScreenshot && input.screenshotDataUrl?.startsWith('data:image/png;base64,')) {
    try {
      const base64 = input.screenshotDataUrl.slice('data:image/png;base64,'.length);
      const buffer = Buffer.from(base64, 'base64');
      screenshotPath = join(deps.tempDir ?? os.tmpdir(), `stack-mail-papercut-${Date.now()}.png`);
      writeFileSync(screenshotPath, buffer);
    } catch {
      screenshotPath = undefined;
    }
  }

  const title = input.title.trim() || 'Paper cut report';
  const body = formatPaperCutIssueBody({
    description: input.description,
    appVersion: input.appVersion,
    electronVersion: input.electronVersion,
    osInfo: input.osInfo,
    screenshotPath,
  });

  const token = deps.githubToken?.trim();
  if (token) {
    try {
      const fetchImpl = deps.fetchImpl ?? fetch;
      const res = await fetchImpl(`https://api.github.com/repos/${repo}/issues`, {
        method: 'POST',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'user-agent': 'stack-mail-desktop',
        },
        body: JSON.stringify({
          title,
          body,
          labels: ['paper-cut'],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { html_url?: string };
        const issueUrl = data.html_url ?? `https://github.com/${repo}/issues`;
        await deps.openExternal(issueUrl);
        return { ok: true, mode: 'api', issueUrl, screenshotPath };
      }
    } catch {
      // Fall through cleanly to pre-filled browser URL.
    }
  }

  const issueUrl = buildGitHubNewIssueUrl(repo, title, body);
  await deps.openExternal(issueUrl);
  return { ok: true, mode: 'browser', issueUrl, screenshotPath };
}
