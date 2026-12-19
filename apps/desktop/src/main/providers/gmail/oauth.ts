import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

export const GMAIL_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email',
];

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret?: string;
  authBaseUrl?: string;
  tokenUrl?: string;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope?: string;
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = base64Url(randomBytes(32));
  const codeChallenge = base64Url(createHash('sha256').update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

export function buildAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  authBaseUrl?: string;
}): string {
  const url = new URL(params.authBaseUrl ?? 'https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GMAIL_OAUTH_SCOPES.join(' '));
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('state', params.state);
  return url.toString();
}

export async function exchangeAuthCode(
  config: GoogleOAuthConfig,
  params: { code: string; codeVerifier: string; redirectUri: string },
  fetchImpl: typeof fetch = fetch,
): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    client_id: config.clientId,
    code: params.code,
    code_verifier: params.codeVerifier,
    redirect_uri: params.redirectUri,
    grant_type: 'authorization_code',
  });
  if (config.clientSecret) {
    body.set('client_secret', config.clientSecret);
  }

  const res = await fetchImpl(config.tokenUrl ?? 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google OAuth token exchange failed (${res.status}): ${errText}`);
  }
  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!data.access_token || !data.refresh_token) {
    throw new Error('Google OAuth did not return both access_token and refresh_token');
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    scope: data.scope,
  };
}

export async function refreshAccessToken(
  config: GoogleOAuthConfig,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ accessToken: string; expiresAt: number }> {
  const body = new URLSearchParams({
    client_id: config.clientId,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  if (config.clientSecret) {
    body.set('client_secret', config.clientSecret);
  }

  const res = await fetchImpl(config.tokenUrl ?? 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google OAuth refresh failed (${res.status}): ${errText}`);
  }
  const data = (await res.json()) as { access_token: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Google OAuth refresh returned no access_token');
  }
  return {
    accessToken: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
}

/**
 * Runs the installed-app OAuth 2.0 PKCE loopback flow on 127.0.0.1:<random port>.
 */
export async function runGmailOAuthLoopback(
  config: GoogleOAuthConfig,
  openBrowser: (authUrl: string) => Promise<void> | void,
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<OAuthTokens> {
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
      const authCode = reqUrl.searchParams.get('code');

      if (error) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(
          '<html><body><h2>Sign-in cancelled</h2><p>You can close this tab.</p></body></html>',
        );
        finish(new Error(`Google OAuth error: ${error}`));
        return;
      }

      if (!authCode || returnedState !== expectedState) {
        res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><body><h2>Invalid OAuth callback</h2></body></html>');
        finish(new Error('Invalid OAuth callback state or missing code'));
        return;
      }

      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<html><body><h2>Connected to Stack Mail</h2><p>You can close this tab and return to Stack Mail.</p></body></html>',
      );
      finish(null, authCode);
    });

    const timer = setTimeout(() => {
      finish(new Error('Timed out waiting for Google sign-in callback'));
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
      const authUrl = buildAuthUrl({
        clientId: config.clientId,
        redirectUri,
        codeChallenge,
        state: expectedState,
        authBaseUrl: config.authBaseUrl,
      });
      Promise.resolve(openBrowser(authUrl)).catch((err) => {
        finish(err instanceof Error ? err : new Error(String(err)));
      });
    });
  });

  return exchangeAuthCode(config, { code, codeVerifier, redirectUri }, fetchImpl);
}
