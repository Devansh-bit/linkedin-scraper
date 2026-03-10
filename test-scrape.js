// Quick debug script — run with: node test-scrape.js
// Requires: BROWSERLESS_URL, BROWSERLESS_TOKEN, LI_AT in env
require('dotenv').config({ path: './linkedin-scraper/.env' });

const { chromium } = require('playwright');

const BROWSERLESS_URL = process.env.BROWSERLESS_URL || 'ws://localhost:3000';
const BROWSERLESS_TOKEN = process.env.BROWSERLESS_TOKEN || '';
const LI_AT = process.env.LI_AT || '';

function buildWsEndpoint() {
  const url = new URL(BROWSERLESS_URL);
  if (BROWSERLESS_TOKEN) url.searchParams.set('token', BROWSERLESS_TOKEN);
  return url.toString();
}

const t = label => { console.log(`[${new Date().toISOString()}] ${label}`); };

async function main() {
  const endpoint = buildWsEndpoint();
  t(`Connecting to: ${endpoint}`);

  const browser = await chromium.connectOverCDP(endpoint);
  t('Connected to browser');

  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();
  t('Page created');

  // Step 1: navigate to home with commit
  t('Navigating to linkedin.com (commit)...');
  await page.goto('https://www.linkedin.com/', { waitUntil: 'commit', timeout: 30000 });
  t(`After home nav — URL: ${page.url()}`);

  // Set cookie
  await context.addCookies([{
    name: 'li_at', value: LI_AT,
    domain: '.linkedin.com', path: '/',
    httpOnly: true, secure: true, sameSite: 'None',
  }]);
  t('Cookie set');

  // Step 2: navigate to profile
  const profileUrl = 'https://www.linkedin.com/in/williamhgates';
  t(`Navigating to profile (commit, 90s timeout)...`);
  await page.goto(profileUrl, { waitUntil: 'commit', timeout: 90000 });
  t(`After profile nav — URL: ${page.url()}`);

  // Check if redirected to auth wall
  const url = page.url();
  t(`Current URL: ${url}`);
  if (url.includes('/login') || url.includes('/authwall') || url.includes('/checkpoint')) {
    t('AUTH FAILURE — redirected to login/authwall');
    await context.close(); await browser.close();
    return;
  }

  // Wait for DOM
  t('Waiting for domcontentloaded...');
  await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(e => t(`DOMContentLoaded timeout: ${e.message}`));
  t(`After domcontentloaded — URL: ${page.url()}`);

  // Wait for h1
  t('Waiting for h1...');
  await page.waitForSelector('h1', { timeout: 15000 }).catch(e => t(`h1 timeout: ${e.message}`));

  // Get page title and h1
  const title = await page.title();
  const h1 = await page.$eval('h1', el => el.innerText).catch(() => '(no h1)');
  t(`Page title: "${title}"`);
  t(`h1: "${h1}"`);

  // Dump first 500 chars of body
  const bodySnippet = await page.evaluate(() => document.body?.innerText?.slice(0, 300)).catch(() => '(error)');
  t(`Body snippet: ${bodySnippet}`);

  await context.close();
  await browser.close();
  t('Done');
}

main().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
