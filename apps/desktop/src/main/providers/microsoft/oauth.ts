import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

export const MICROSOFT_OAUTH_SCOPES = [
  'offline_access',
  'openid',
  'profile',
  'email',
  'https://graph.microsoft.com/User.Read',
  'https://graph.microsoft.com/Mail.ReadWrite',
  'https://graph.microsoft.com/Mail.Send',
];

export interface MicrosoftOAuthConfig {
  clientId: string;
  clientSecret?: string;
  tenantId?: string;
  authBaseUrl?: string;
  tokenUrl?: string;
}

export interface MicrosoftOAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope?: string;
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function resolveAuthUrl(tenantId?: string, authBaseUrl?: string): string {
  if (authBaseUrl) {
    return authBaseUrl;
  }
  const tenant = encodeURIComponent(tenantId?.trim() || 'common');
  return `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`;
}

function resolveTokenUrl(config: Pick<MicrosoftOAuthConfig, 'tenantId' | 'tokenUrl'>): string {
  if (config.tokenUrl) {
    return config.tokenUrl;
  }
  const tenant = encodeURIComponent(config.tenantId?.trim() || 'common');
  return `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = base64Url(randomBytes(32));
  const codeChallenge = base64Url(createHash('sha256').update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

export function buildMicrosoftAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  tenantId?: string;
  authBaseUrl?: string;
  scopes?: string[];
  prompt?: string;
  loginHint?: string;
}): string {
  const url = new URL(resolveAuthUrl(params.tenantId, params.authBaseUrl));
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('response_mode', 'query');
  url.searchParams.set('scope', (params.scopes ?? MICROSOFT_OAUTH_SCOPES).join(' '));
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', params.prompt ?? 'select_account');
  url.searchParams.set('state', params.state);
  if (params.loginHint) {
    url.searchParams.set('login_hint', params.loginHint);
  }
  return url.toString();
}

export async function exchangeMicrosoftAuthCode(
  config: MicrosoftOAuthConfig,
  params: { code: string; codeVerifier: string; redirectUri: string },
  fetchImpl: typeof fetch = fetch,
): Promise<MicrosoftOAuthTokens> {
  const body = new URLSearchParams({
    client_id: config.clientId,
    code: params.code,
    code_verifier: params.codeVerifier,
    redirect_uri: params.redirectUri,
    grant_type: 'authorization_code',
    scope: MICROSOFT_OAUTH_SCOPES.join(' '),
  });
  if (config.clientSecret) {
    body.set('client_secret', config.clientSecret);
  }

  const res = await fetchImpl(resolveTokenUrl(config), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Microsoft OAuth token exchange failed (${res.status}): ${errText}`);
  }
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!data.access_token || !data.refresh_token) {
    throw new Error('Microsoft OAuth did not return both access_token and refresh_token');
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    scope: data.scope,
  };
}

export async function refreshMicrosoftAccessToken(
  config: MicrosoftOAuthConfig,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ accessToken: string; refreshToken: string; expiresAt: number; scope?: string }> {
  const body = new URLSearchParams({
    client_id: config.clientId,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
    scope: MICROSOFT_OAUTH_SCOPES.join(' '),
  });
  if (config.clientSecret) {
    body.set('client_secret', config.clientSecret);
  }

  const res = await fetchImpl(resolveTokenUrl(config), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Microsoft OAuth refresh failed (${res.status}): ${errText}`);
  }
  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!data.access_token) {
    throw new Error('Microsoft OAuth refresh returned no access_token');
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    scope: data.scope,
  };
}

const SUCCESS_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Connected to Mino</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f8fafc; color: #0f172a; }
      .card { text-align: center; padding: 2rem 2.5rem; border-radius: 12px; background: #ffffff; box-shadow: 0 4px 24px rgba(15, 23, 42, 0.08); }
      h2 { margin: 0 0 0.5rem; font-size: 1.25rem; }
      p { margin: 0; color: #475569; }
    </style>
  </head>
  <body>
    <div class="card">
      <h2>Connected to Mino — you can close this tab.</h2>
      <p>Your Microsoft account is now linked with Mino.</p>
    </div>
  </body>
</html>`;

/**
 * Runs the public native desktop OAuth 2.0 PKCE loopback flow on 127.0.0.1:<ephemeral port>.
 */
export async function runMicrosoftOAuthLoopback(
  config: MicrosoftOAuthConfig,
  openExternal: (authUrl: string) => Promise<void> | void,
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch; loginHint?: string } = {},
): Promise<{ tokens: MicrosoftOAuthTokens }> {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const expectedState = base64Url(randomBytes(16));

  let redirectUri = '';

  const code = await new Promise<string>((resolve, reject) => {
    let settled = false;
    const server = createServer((req, res) => {
      if (!req.url) {
        res.writeHead(400).end('Bad request');
        return;
      }
      const reqUrl = new URL(req.url, redirectUri || 'http://127.0.0.1');
      if (reqUrl.pathname !== '/oauth2callback') {
        res.writeHead(404).end('Not found');
        return;
      }

      const returnedState = reqUrl.searchParams.get('state');
      const error = reqUrl.searchParams.get('error');
      const errorDescription = reqUrl.searchParams.get('error_description');
      const authCode = reqUrl.searchParams.get('code');

      if (error) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(
          '<html><body><h2>Sign-in cancelled</h2><p>You can close this tab.</p></body></html>',
        );
        const detail = errorDescription ? `${error}: ${errorDescription}` : error;
        finish(new Error(`Microsoft OAuth error: ${detail}`));
        return;
      }

      if (!authCode || returnedState !== expectedState) {
        res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><body><h2>Invalid OAuth callback</h2></body></html>');
        finish(new Error('Invalid OAuth callback state or missing code'));
        return;
      }

      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(SUCCESS_HTML);
      finish(null, authCode);
    });

    const timer = setTimeout(() => {
      finish(new Error('Timed out waiting for Microsoft sign-in callback'));
    }, timeoutMs);

    const finish = (err: Error | null, authCode?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      if (err) reject(err);
      else resolve(authCode ?? '');
    };

    server.on('error', (err) => finish(err));

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        finish(new Error('Failed to bind loopback OAuth server'));
        return;
      }
      redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;
      const authUrl = buildMicrosoftAuthUrl({
        clientId: config.clientId,
        redirectUri,
        codeChallenge,
        state: expectedState,
        tenantId: config.tenantId,
        authBaseUrl: config.authBaseUrl,
        loginHint: opts.loginHint,
      });
      Promise.resolve(openExternal(authUrl)).catch((err) => {
        finish(err instanceof Error ? err : new Error(String(err)));
      });
    });
  });

  const tokens = await exchangeMicrosoftAuthCode(
    config,
    { code, codeVerifier, redirectUri },
    fetchImpl,
  );
  return { tokens };
}
