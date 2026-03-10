// LinkedIn Cookie Sync — background.js
// Pushes all LinkedIn cookies to the scraper every time you visit LinkedIn.
// This keeps JSESSIONID and other session cookies fresh automatically.

const SCRAPER_URL = 'https://scraper.exempl4r.xyz/refresh-cookies';
const API_KEY = '977101e9d0c01f6d1f1b00508aa9f103';

// Throttle: don't push more than once per minute
let lastPushed = 0;
const THROTTLE_MS = 60 * 1000;

// Only push on real LinkedIn page navigations (not background XHR tabs)
browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return;
  if (!tab.url || !tab.url.includes('linkedin.com')) return;

  const now = Date.now();
  if (now - lastPushed < THROTTLE_MS) return;
  lastPushed = now;

  pushCookies();
});

async function pushCookies() {
  try {
    const cookies = await browser.cookies.getAll({ domain: '.linkedin.com' });
    if (!cookies.length) return;

    // Build a cookie header string in the same format LinkedIn expects
    const cookieStr = cookies.map(c => `${c.name}=${c.value}`).join('; ');

    if (!cookieStr.includes('li_at')) {
      console.log('[cookie-sync] li_at not present — skipping push');
      return;
    }

    const res = await fetch(SCRAPER_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY,
      },
      body: JSON.stringify({ cookies: cookieStr }),
    });

    if (res.ok) {
      console.log('[cookie-sync] Cookies pushed successfully');
    } else {
      console.warn('[cookie-sync] Push failed:', res.status, await res.text());
    }
  } catch (e) {
    console.error('[cookie-sync] Error:', e.message);
  }
}
