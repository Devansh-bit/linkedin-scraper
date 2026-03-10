# linkedin-scraper

A self-hosted LinkedIn profile scraper microservice. Scrapes profiles via LinkedIn's internal Voyager API (no browser required), caches results in Postgres for 7 days, and exposes a simple REST API secured by an API key.

## How it works

- Uses LinkedIn's internal Voyager API (`/voyager/api/identity/dash/profiles`) with a real Firefox session cookie — no headless browser needed
- Requests queue with single concurrency and a 3–7s random delay to avoid rate limits
- Results are cached in Postgres; repeat lookups return instantly from cache
- JSESSIONID (expires every few hours) is auto-refreshed when stale; only `li_at` needs periodic manual updates (expires after months)

## API

All endpoints except `/health` require the `X-API-Key` header.

| Method | Path | Description |
|---|---|---|
| `POST` | `/scrape` | Scrape a profile (or return cached) |
| `GET` | `/profile?url=` | Return cached profile without scraping |
| `DELETE` | `/profile?url=` | Invalidate a cache entry |
| `POST` | `/refresh-cookies` | Push fresh LinkedIn cookies (used by browser extension) |
| `GET` | `/health` | Health check |

### POST /scrape

```bash
curl -X POST https://scraper.example.com/scrape \
  -H "X-API-Key: your_api_key" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://www.linkedin.com/in/williamhgates"}'
```

```json
{
  "cached": false,
  "scraped_at": "2026-03-10T04:00:00Z",
  "profile": {
    "url": "https://www.linkedin.com/in/williamhgates",
    "name": "Bill Gates",
    "headline": "Co-chair, Bill & Melinda Gates Foundation",
    "location": "Seattle, Washington, United States",
    "about": "...",
    "experience": [
      { "title": "Co-chair", "company": "Bill & Melinda Gates Foundation", "duration": "Jan 2000 – Present", "location": "...", "description": "..." }
    ],
    "education": [
      { "school": "Harvard University", "degree": "...", "dates": "..." }
    ],
    "skills": ["Philanthropy", "Global Health", "..."]
  }
}
```

**Errors:**
- `401` — Invalid API key, or LinkedIn session expired (update cookies)
- `429` — Queue full (> 5 pending), retry later
- `500` — Scrape failed

## Setup

### Environment variables

Copy `.env.example` to `.env` and fill in:

```env
API_KEY=generate_a_random_32_char_hex_key
LINKEDIN_COOKIES=bcookie="v=2&..."; bscookie="v=1&..."; JSESSIONID="ajax:..."; li_at=AQEDA...; lidc="b=..."; lang=v=2&lang=en-us
POSTGRES_URL=postgresql://user:password@postgres:5432/linkedin_scraper
PORT=3001
CACHE_TTL_DAYS=7
```

**Getting LinkedIn cookies:**
1. Log into LinkedIn in Firefox
2. Open DevTools → Network tab → refresh the page
3. Click any request to `www.linkedin.com` → Headers → find `Cookie:`
4. Copy the full cookie string value into `LINKEDIN_COOKIES`

Required cookies: `li_at`, `JSESSIONID`, `bcookie`, `bscookie`, `lidc`

### Docker (recommended)

```yaml
# docker-compose.yml
services:
  linkedin-scraper:
    build: ./linkedin-scraper
    env_file: ./linkedin-scraper/.env
    networks:
      - app-net
    depends_on:
      - postgres
    restart: unless-stopped
```

```bash
docker compose up -d --build linkedin-scraper
```

### Local

```bash
npm install
cp .env.example .env   # fill in your values
node src/index.js
```

Requires Node.js >= 22 and a running Postgres instance.

### Postgres schema

The table is created automatically on startup:

```sql
CREATE TABLE profiles (
  id         SERIAL PRIMARY KEY,
  url        TEXT UNIQUE NOT NULL,
  data       JSONB NOT NULL,
  scraped_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

## Keeping cookies fresh

LinkedIn cookies expire at different rates:
- `JSESSIONID` — expires every few hours; **auto-refreshed** by the scraper
- `li_at` — expires after months; needs manual update

**To update cookies manually:**
1. Get a fresh cookie string from Firefox DevTools (see above)
2. Update `LINKEDIN_COOKIES` in `.env` on the server
3. Restart the container: `docker compose restart linkedin-scraper`

**Or install the Firefox extension** (`firefox-extension/`) for fully automatic updates — it pushes fresh cookies to `POST /refresh-cookies` every time you visit LinkedIn.

## Roadmap

This is a foundational service for **kgp-nexus** — a platform providing job-finding tools for IIT Kharagpur students. Planned work across four tracks:

### Additional scrapers

- [ ] **People search** — search LinkedIn by keyword, title, company, location; return paginated profile stubs
- [ ] **Job postings** — scrape job listings by query/filters (title, company, location, date posted); extract JD, requirements, apply link
- [ ] **Company pages** — headcount, industry, description, leadership, recent posts
- [ ] **Bulk profile scrape** — accept an array of URLs, queue them all, stream results back as they complete
- [ ] **Connection graph** — given a profile, return 1st/2nd-degree connections (for warm intro mapping)
- [ ] **Alumni finder** — search for IIT KGP alumni at a given company (people search + filter by school)

### Multi-user & auth

- [ ] **User accounts** — each student gets their own API key; usage tracked per user
- [ ] **Per-user cookie storage** — each user brings their own LinkedIn session; no shared throwaway account
- [ ] **OAuth login** — sign in with Google (institute email `@iitkgp.ac.in` restriction) instead of manually managed API keys
- [ ] **Rate limiting per user** — fair-use quotas so one user can't starve others
- [ ] **Admin dashboard** — view active users, cache stats, queue depth, cookie health

### API & platform

- [ ] **Webhook support** — `POST /scrape` accepts a `callback_url`; result POSTed asynchronously when ready
- [ ] **Batch endpoint** — `POST /scrape/batch` accepts up to 50 URLs, returns job ID for polling
- [ ] **Cache invalidation rules** — configurable TTL per profile type (e.g. shorter for job postings)
- [ ] **OpenAPI spec** — machine-readable API docs for easy integration from n8n, frontend, other services
- [ ] **SDKs** — thin JS/Python clients wrapping the REST API

### Student-facing features (kgp-nexus)

- [ ] **Referral mapper** — given a target company, find KGP alumni there and surface warm intro paths
- [ ] **JD parser** — extract required skills, experience level, and keywords from a job description
- [ ] **Resume gap analyzer** — compare a student's LinkedIn profile against a JD; surface missing keywords
- [ ] **Cold email generator** — compose personalised outreach using scraped profile + job context (n8n integration)
- [ ] **Job alert bot** — monitor saved searches, notify via Telegram/email when new postings match

## Firefox extension

Located in `firefox-extension/`. Automatically keeps the scraper's cookies up to date.

**Install (temporary):**
1. Go to `about:debugging#/runtime/this-firefox`
2. Click "Load Temporary Add-on" → select `firefox-extension/manifest.json`

**Install (permanent, requires Firefox Developer Edition):**
```bash
cd firefox-extension && zip -r ../linkedin-cookie-sync.zip manifest.json background.js
```
Install the zip via `about:addons` → gear → "Install Add-on From File"
