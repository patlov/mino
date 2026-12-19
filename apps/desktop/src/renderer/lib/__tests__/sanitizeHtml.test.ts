import { describe, expect, it, vi } from 'vitest';
import {
  buildReaderSrcDoc,
  isDeceptiveLink,
  type PurifyLike,
  rewriteCidUrls,
  sanitizeEmailHtml,
  sanitizeWithPurify,
  stripRemoteImagesFromHtml,
} from '../sanitizeHtml.js';

describe('isDeceptiveLink', () => {
  it('flags mismatched hostnames when visible text is a full URL', () => {
    expect(isDeceptiveLink('https://paypal.com/login', 'https://evil.example/steal')).toBe(true);
    expect(isDeceptiveLink('http://chase.com/verify', 'https://chase.com.phish.net/login')).toBe(
      true,
    );
  });

  it('flags mismatched hostnames when visible text is a bare hostname or domain/path', () => {
    expect(isDeceptiveLink('paypal.com/verify', 'https://phish.example/paypal')).toBe(true);
    expect(isDeceptiveLink('www.apple.com', 'https://apple-support.bad.org')).toBe(true);
  });

  it('allows matching hostnames case-insensitively and ignoring leading www.', () => {
    expect(isDeceptiveLink('https://www.PayPal.com/login', 'https://paypal.com/signin')).toBe(
      false,
    );
    expect(isDeceptiveLink('PAYPAL.COM/home', 'https://www.paypal.com/home')).toBe(false);
    expect(isDeceptiveLink('docs.example.org/guide', 'https://docs.example.org/guide')).toBe(false);
  });

  it('does not flag ordinary link text, filenames, or non-http links', () => {
    expect(
      isDeceptiveLink('Click here to review your invoice', 'https://billing.example.com'),
    ).toBe(false);
    expect(isDeceptiveLink('Version 2.1', 'https://example.com/releases')).toBe(false);
    expect(isDeceptiveLink('quarterly-report.pdf', 'https://files.example.com/dl/123')).toBe(false);
    expect(isDeceptiveLink('support@paypal.com', 'https://evil.example')).toBe(false);
    expect(isDeceptiveLink('https://paypal.com', 'mailto:help@evil.example')).toBe(false);
    expect(isDeceptiveLink('https://paypal.com', '#section')).toBe(false);
  });
});

describe('rewriteCidUrls', () => {
  it('rewrites cid: image URLs using cidMap (case-insensitive and with angle brackets)', () => {
    const html = '<img src="cid:logo@example.com" alt="Logo"><img src=\'CID:banner@example.com\'>';
    const rewritten = rewriteCidUrls(html, {
      '<logo@example.com>': 'data:image/png;base64,AAAA',
      'banner@example.com': 'data:image/jpeg;base64,BBBB',
    });

    expect(rewritten).toContain('src="data:image/png;base64,AAAA"');
    expect(rewritten).toContain('src="data:image/jpeg;base64,BBBB"');
    expect(rewritten).not.toContain('cid:logo@example.com');
  });

  it('leaves non-cid URLs untouched', () => {
    const html = '<img src="https://cdn.example.com/pic.png">';
    expect(rewriteCidUrls(html, { 'x@y': 'data:image/png;base64,AA' })).toBe(html);
  });
});

describe('stripRemoteImagesFromHtml', () => {
  it('strips remote http/https/protocol-relative img src and srcset and counts them', () => {
    const html = [
      '<img src="https://tracker.example/pixel.gif" width="1" height="1">',
      '<img src="http://cdn.example/banner.jpg" srcset="https://cdn.example/banner@2x.jpg 2x">',
      '<img src="//cdn.example/proto-rel.png">',
      '<img src="data:image/png;base64,AAAA">',
    ].join('');

    const result = stripRemoteImagesFromHtml(html);

    expect(result.blockedRemoteImages).toBe(3);
    expect(result.html).not.toContain('tracker.example');
    expect(result.html).not.toContain('cdn.example/banner.jpg');
    expect(result.html).not.toContain('banner@2x.jpg');
    expect(result.html).not.toContain('proto-rel.png');
    expect(result.html).toContain('data:image/png;base64,AAAA');
  });

  it('strips remote url(...) in inline styles and <style> blocks and counts them', () => {
    const html =
      '<style>.hero { background-image: url("https://tracker.example/bg.png"); }</style>' +
      '<div style="background: url(http://tracker.example/cell.gif) no-repeat">Hi</div>';

    const result = stripRemoteImagesFromHtml(html);

    expect(result.blockedRemoteImages).toBe(2);
    expect(result.html).not.toContain('https://tracker.example/bg.png');
    expect(result.html).not.toContain('http://tracker.example/cell.gif');
    expect(result.html).toContain('background-image: none');
    expect(result.html).toContain('background: none');
  });
});

describe('buildReaderSrcDoc', () => {
  it('disallows https: in img-src CSP by default when allowRemoteImages is false', () => {
    const doc = buildReaderSrcDoc('<p>Hello</p>', false);

    expect(doc).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: cid:; font-src data:;">`,
    );
    expect(doc).not.toContain('img-src data: cid: https:');
    expect(doc).toContain('color-scheme: light dark;');
    expect(doc).toContain('<body><p>Hello</p></body>');
  });

  it('includes https: in img-src CSP only when allowRemoteImages is true', () => {
    const doc = buildReaderSrcDoc('<p>Hello</p>', true);

    expect(doc).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: cid: https:; font-src data:;">`,
    );
  });
});

describe('sanitizeEmailHtml', () => {
  it('strips dangerous tags, event handlers, and javascript: URLs', () => {
    const raw = [
      '<base href="https://evil.example/">',
      '<meta http-equiv="refresh" content="0;url=https://evil.example">',
      '<link rel="stylesheet" href="https://evil.example/x.css">',
      '<script>alert(1)</script>',
      '<iframe src="https://evil.example/frame"></iframe>',
      '<object data="https://evil.example/a.swf"></object>',
      '<embed src="https://evil.example/b.swf">',
      '<form action="https://evil.example/steal"><input type="password"><button>Send</button></form>',
      '<p onclick="alert(2)" onmouseover=alert(3)>Safe text</p>',
      '<img src="data:image/png;base64,AAAA" onerror="alert(4)">',
      '<a href="javascript:alert(5)">Bad js link</a>',
      '<a href="JaVaScRiPt:alert(6)">Mixed case js link</a>',
    ].join('');

    const result = sanitizeEmailHtml(raw, { allowRemoteImages: false, cidMap: {} });

    expect(result.html).toContain('Safe text');
    expect(result.html).not.toMatch(/<script\b/i);
    expect(result.html).not.toMatch(/<iframe\b/i);
    expect(result.html).not.toMatch(/<object\b/i);
    expect(result.html).not.toMatch(/<embed\b/i);
    expect(result.html).not.toMatch(/<form\b/i);
    expect(result.html).not.toMatch(/<input\b/i);
    expect(result.html).not.toMatch(/<button\b/i);
    expect(result.html).not.toMatch(/<base\b/i);
    expect(result.html).not.toMatch(/<meta\b/i);
    expect(result.html).not.toMatch(/<link\b/i);
    expect(result.html).not.toMatch(/\bon(?:click|mouseover|error)\s*=/i);
    expect(result.html).not.toMatch(/javascript:/i);
  });

  it('hardens anchor links and warns inline on deceptive links', () => {
    const raw =
      '<p><a href="https://evil.example/login">https://paypal.com/login</a> ' +
      '<a href="https://example.com/ok">Read docs</a></p>';

    const result = sanitizeEmailHtml(raw, { allowRemoteImages: false, cidMap: {} });

    expect(result.deceptiveLinks).toEqual([
      { text: 'https://paypal.com/login', href: 'https://evil.example/login' },
    ]);
    expect(result.html).toContain('target="_blank"');
    expect(result.html).toContain('rel="noopener noreferrer"');
    expect(result.html).toContain('title="https://evil.example/login"');
    expect(result.html).toContain('title="https://example.com/ok"');
    expect(result.html).toContain('[⚠ goes to evil.example]');
  });

  it('rewrites cid: images and respects allowRemoteImages flag', () => {
    const raw = '<img src="cid:inline1"><img src="https://remote.example/photo.jpg">';

    const blocked = sanitizeEmailHtml(raw, {
      allowRemoteImages: false,
      cidMap: { inline1: 'data:image/png;base64,INLINE' },
    });
    expect(blocked.blockedRemoteImages).toBe(1);
    expect(blocked.html).toContain('data:image/png;base64,INLINE');
    expect(blocked.html).not.toContain('https://remote.example/photo.jpg');

    const allowed = sanitizeEmailHtml(raw, {
      allowRemoteImages: true,
      cidMap: { inline1: 'data:image/png;base64,INLINE' },
    });
    expect(allowed.blockedRemoteImages).toBe(0);
    expect(allowed.html).toContain('data:image/png;base64,INLINE');
    expect(allowed.html).toContain('https://remote.example/photo.jpg');
  });

  it('delegates sanitization through sanitizeWithPurify when passed a purify instance', () => {
    const mockPurify: PurifyLike = {
      isSupported: true,
      sanitize: vi.fn((src: string) => src.replace(/<script[\s\S]*?<\/script>/gi, '')),
    };

    const result = sanitizeWithPurify(
      mockPurify,
      '<script>bad()</script><a href="https://phish.test">bank.com/verify</a><img src="https://img.test/a.png">',
      { allowRemoteImages: false, cidMap: {} },
    );

    expect(mockPurify.sanitize).toHaveBeenCalledTimes(1);
    expect(result.html).not.toContain('<script>');
    expect(result.blockedRemoteImages).toBe(1);
    expect(result.deceptiveLinks).toEqual([
      { text: 'bank.com/verify', href: 'https://phish.test' },
    ]);
    expect(result.html).toContain('[⚠ goes to phish.test]');
  });
});
