export type ExternalUrlDecision =
  | { action: 'open' }
  | { action: 'confirm'; protocol: string }
  | { action: 'block'; reason: string };

const CONFIRMABLE_PROTOCOLS = new Set(['http:', 'mailto:']);

export function classifyExternalUrl(rawUrl: string): ExternalUrlDecision {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { action: 'block', reason: 'Invalid URL' };
  }

  if (parsed.protocol === 'https:') {
    return { action: 'open' };
  }

  if (CONFIRMABLE_PROTOCOLS.has(parsed.protocol)) {
    return { action: 'confirm', protocol: parsed.protocol };
  }

  return { action: 'block', reason: `Blocked protocol ${parsed.protocol}` };
}

export function buildAppShellCsp(devServerUrl?: string): string {
  if (devServerUrl) {
    const origin = new URL(devServerUrl).origin;
    const wsOrigin = origin.replace(/^http/, 'ws');
    return [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline' ${origin}`,
      `style-src 'self' 'unsafe-inline' ${origin}`,
      `img-src 'self' data: https: ${origin}`,
      `connect-src 'self' ${origin} ${wsOrigin}`,
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; ');
  }

  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function isAllowedAppNavigation(targetUrl: string, allowedOrigin?: string): boolean {
  if (!allowedOrigin) {
    return false;
  }
  try {
    return new URL(targetUrl).origin === new URL(allowedOrigin).origin;
  } catch {
    return false;
  }
}
