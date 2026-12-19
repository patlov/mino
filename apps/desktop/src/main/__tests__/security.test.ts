import { describe, expect, it } from 'vitest';
import { buildAppShellCsp, classifyExternalUrl, isAllowedAppNavigation } from '../security.js';

describe('security helpers', () => {
  it('classifies external URLs by protocol safety', () => {
    expect(classifyExternalUrl('https://example.com/path')).toEqual({ action: 'open' });
    expect(classifyExternalUrl('http://example.com')).toEqual({
      action: 'confirm',
      protocol: 'http:',
    });
    expect(classifyExternalUrl('mailto:test@example.com')).toEqual({
      action: 'confirm',
      protocol: 'mailto:',
    });
    expect(classifyExternalUrl('javascript:alert(1)').action).toBe('block');
    expect(classifyExternalUrl('file:///etc/passwd').action).toBe('block');
    expect(classifyExternalUrl('data:text/html,hi').action).toBe('block');
    expect(classifyExternalUrl('not a url').action).toBe('block');
  });

  it('builds a strict production CSP and allows Vite dev origin only in dev mode', () => {
    const prodCsp = buildAppShellCsp();
    expect(prodCsp).toContain("script-src 'self'");
    expect(prodCsp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(prodCsp).toContain("connect-src 'none'");
    expect(prodCsp).toContain("object-src 'none'");

    const devCsp = buildAppShellCsp('http://localhost:5173/index.html');
    expect(devCsp).toContain('http://localhost:5173');
    expect(devCsp).toContain('ws://localhost:5173');
  });

  it('blocks all navigation in production and cross-origin navigation in dev', () => {
    expect(isAllowedAppNavigation('https://example.com')).toBe(false);
    expect(isAllowedAppNavigation('file:///app/index.html')).toBe(false);
    expect(isAllowedAppNavigation('http://localhost:5173/foo', 'http://localhost:5173')).toBe(true);
    expect(isAllowedAppNavigation('https://evil.example', 'http://localhost:5173')).toBe(false);
  });
});
