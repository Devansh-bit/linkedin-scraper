require('dotenv').config();

const express = require('express');
const db = require('./db');
const { scrapeProfile, updateCookies } = require('./scraper');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3001;
const API_KEY = process.env.API_KEY;
const MAX_QUEUE_DEPTH = 5;

// Simple single-concurrency async queue
let queueSize = 0;
let running = false;
const pending = [];

function enqueue(fn) {
  return new Promise((resolve, reject) => {
    pending.push({ fn, resolve, reject });
    queueSize = pending.length + (running ? 1 : 0);
    drain();
  });
}

async function drain() {
  if (running || pending.length === 0) return;
  running = true;
  const { fn, resolve, reject } = pending.shift();
  queueSize = pending.length + 1;
  try { resolve(await fn()); } catch (e) { reject(e); }
  running = false;
  queueSize = pending.length;
  drain();
}

// ── Auth middleware ────────────────────────────────────────────────────────────
function requireApiKey(req, res, next) {
  const key = req.headers['x-api-key'];
  if (!key || key !== API_KEY) {
    return res.status(401).json({ error: 'Invalid or missing X-API-Key' });
  }
  next();
}

// ── Routes ─────────────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', queue: queueSize });
});

// POST /scrape — scrape or return cached profile
app.post('/scrape', requireApiKey, async (req, res) => {
  const { url } = req.body;
  if (!url || !url.includes('linkedin.com')) {
    return res.status(400).json({ error: 'Invalid or missing LinkedIn URL' });
  }

  // Check cache first
  const cached = await db.getProfile(url).catch(() => null);
  if (cached) {
    return res.json({
      cached: true,
      scraped_at: cached.scraped_at,
      profile: cached.data,
    });
  }

  // Reject if queue is too deep
  if (queueSize >= MAX_QUEUE_DEPTH) {
    return res.status(429).json({ error: 'Too many pending requests — try again later' });
  }

  try {
    const profile = await enqueue(() => scrapeProfile(url));
    const scraped_at = await db.upsertProfile(url, profile);
    return res.json({ cached: false, scraped_at, profile });
  } catch (err) {
    if (err.code === 'AUTH_FAILURE') {
      return res.status(401).json({ error: err.message });
    }
    console.error('[scrape]', err);
    return res.status(500).json({ error: 'Scrape failed', detail: err.message });
  }
});

// GET /profile?url=... — return cached profile only
app.get('/profile', requireApiKey, async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'Missing url query param' });

  const cached = await db.getProfile(url).catch(() => null);
  if (!cached) return res.status(404).json({ error: 'No cached profile found' });

  return res.json({ cached: true, scraped_at: cached.scraped_at, profile: cached.data });
});

// POST /refresh-cookies — push fresh LinkedIn cookie jar (called by browser extension)
app.post('/refresh-cookies', requireApiKey, (req, res) => {
  const { cookies } = req.body;
  if (!cookies || typeof cookies !== 'string' || !cookies.includes('li_at')) {
    return res.status(400).json({ error: 'Missing or invalid cookies string (must include li_at)' });
  }
  updateCookies(cookies);
  return res.json({ ok: true });
});

// DELETE /profile?url=... — invalidate cache entry
app.delete('/profile', requireApiKey, async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'Missing url query param' });

  const deleted = await db.deleteProfile(url).catch(() => false);
  return res.json({ deleted });
});

// ── Start ──────────────────────────────────────────────────────────────────────
async function start() {
  await db.init();
  app.listen(PORT, () => {
    console.log(`linkedin-scraper listening on :${PORT}`);
  });
}

start().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
