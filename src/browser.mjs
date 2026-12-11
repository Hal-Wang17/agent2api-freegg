import { SITE, timeout } from './api.mjs';

const refreshURL = SITE + '/api/user/auth/refresh';
const domain = new URL(SITE).hostname;

export function loginCookie(cookies) {
  const matches = cookies.filter(cookie => (cookie.domain === domain || cookie.domain === '.' + domain) &&
    cookie.name === 'new_api_refresh' && cookie.secure && cookie.value);
  return matches.length === 1 ? matches[0].value : undefined;
}

// This login owns a temporary browser context. The provider cookie only ever
// belongs to this new login; the user's regular browser is not attached.
export async function signInBrowser(signal) {
  const { chromium } = await import('playwright-core');
  let browser;
  for (const channel of ['msedge', 'chrome', 'chromium']) {
    signal?.throwIfAborted();
    try { browser = await chromium.launch({ channel, headless: false, timeout: 12000 }); break; } catch {}
  }
  if (!browser) throw new Error('请在运行 Agent2API 的电脑上安装 Edge 或 Chrome，再打开 FreeGG 网站登录');
  const close = () => browser.close().catch(() => {});
  const abort = () => { void close(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    const context = await browser.newContext({ serviceWorkers: 'block' });
    // A logged-in page can rotate the cookie on startup. Hold that request
    // until the temporary browser closes and the plugin owns the handoff.
    await context.route(url => url.origin + url.pathname === refreshURL, async route => {
      const request = route.request();
      if (request.method() === 'POST' && loginCookie(await context.cookies(refreshURL))) return;
      await route.continue();
    });
    const page = await context.newPage();
    await page.goto(SITE + '/sign-in', { waitUntil: 'domcontentloaded', timeout: 30000 });
    return { async finish(callbackSignal) {
      const stop = timeout(callbackSignal ?? signal, 300000);
      while (!stop.aborted && browser.isConnected() && context.pages().length) {
        if (context.pages().some(p => { try { return new URL(p.url()).origin === SITE; } catch { return false; } })) {
          const cookie = loginCookie(await context.cookies(refreshURL));
          if (cookie) return cookie;
        }
        await new Promise(resolve => setTimeout(resolve, 350));
      }
      throw new Error('FreeGG 网站登录已取消或超时');
    }, async close() { signal?.removeEventListener('abort', abort); await close(); } };
  } catch (e) { signal?.removeEventListener('abort', abort); await close(); throw e; }
}
