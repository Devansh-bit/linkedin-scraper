const https = require('https');
const zlib = require('zlib');

// Mutable session state — updated by updateCookies() or auto-refresh
const session = {
  cookies: process.env.LINKEDIN_COOKIES || '',
  jsession: '',
};

function getCookie(cookieStr, name) {
  const m = cookieStr.match(new RegExp(`(?:^|;)\\s*${name}=("?)(.*?)\\1(?:;|$)`));
  return m ? m[2] : '';
}

function extractJsession(cookieStr) {
  return getCookie(cookieStr, 'JSESSIONID');
}

// Called on startup and whenever cookies are refreshed
function initSession(cookieStr) {
  session.cookies = cookieStr;
  session.jsession = extractJsession(cookieStr);
}

initSession(session.cookies);

// Called by index.js POST /refresh-cookies
function updateCookies(newCookieStr) {
  initSession(newCookieStr);
  console.log('[cookies] Updated — new JSESSIONID:', session.jsession ? 'present' : 'MISSING');
}

// ── HTTP helper ────────────────────────────────────────────────────────────────

const BASE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:148.0) Gecko/20100101 Firefox/148.0',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'gzip, deflate, br',
  'Pragma': 'no-cache',
  'Cache-Control': 'no-cache',
};

function request(path, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: 'www.linkedin.com',
      path,
      method: 'GET',
      headers: {
        ...BASE_HEADERS,
        Cookie: session.cookies,
        ...extraHeaders,
      },
      timeout: 30000,
    };

    const req = https.request(opts, res => {
      const enc = res.headers['content-encoding'] || '';
      const chunks = [];

      let stream = res;
      if (enc.includes('gzip')) stream = res.pipe(zlib.createGunzip());
      else if (enc.includes('br')) stream = res.pipe(zlib.createBrotliDecompress());
      else if (enc.includes('deflate')) stream = res.pipe(zlib.createInflate());

      stream.on('data', d => chunks.push(d));
      stream.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
      );
      stream.on('error', reject);
    });

    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    req.on('error', reject);
    req.end();
  });
}

// ── JSESSIONID auto-refresh ────────────────────────────────────────────────────
// LinkedIn JSESSIONID expires every few hours. li_at lasts months.
// When the Voyager API 302s, we can often get a fresh JSESSIONID by hitting
// the homepage — LinkedIn sets it in Set-Cookie even for non-browser clients.

async function tryRefreshJsession() {
  console.log('[cookies] JSESSIONID may be stale — attempting auto-refresh via homepage');
  try {
    const res = await request('/', {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
    });

    const setCookies = res.headers['set-cookie'] || [];
    let newJsession = '';
    for (const c of setCookies) {
      const m = c.match(/JSESSIONID=("?)([^;"]+)\1/);
      if (m) { newJsession = m[2]; break; }
    }

    if (newJsession && newJsession !== session.jsession) {
      // Splice the new JSESSIONID into the stored cookie string
      const updated = session.cookies.replace(
        /(?:^|(?<=;)\s*)JSESSIONID="?[^;"]*"?/,
        `JSESSIONID="${newJsession}"`
      );
      session.cookies = updated || session.cookies;
      session.jsession = newJsession;
      console.log('[cookies] JSESSIONID refreshed successfully');
      return true;
    }

    console.log('[cookies] Auto-refresh: no new JSESSIONID in Set-Cookie');
    return false;
  } catch (e) {
    console.warn('[cookies] Auto-refresh failed:', e.message);
    return false;
  }
}

function authError() {
  return Object.assign(
    new Error('LinkedIn session expired — update LINKEDIN_COOKIES in .env'),
    { code: 'AUTH_FAILURE' }
  );
}

function randomDelay(min = 3000, max = 7000) {
  return new Promise(r => setTimeout(r, Math.floor(Math.random() * (max - min + 1)) + min));
}

// ── Scraper ────────────────────────────────────────────────────────────────────

async function scrapeProfile(profileUrl) {
  await randomDelay();

  const profileId = profileUrl.match(/linkedin\.com\/in\/([^/?#]+)/)?.[1];
  if (!profileId) throw new Error('Invalid LinkedIn profile URL');

  if (!session.jsession) throw authError();

  const apiPath =
    `/voyager/api/identity/dash/profiles` +
    `?q=memberIdentity&memberIdentity=${encodeURIComponent(profileId)}` +
    `&decorationId=com.linkedin.voyager.dash.deco.identity.profile.FullProfileWithEntities-93`;

  const voyagerHeaders = {
    Accept: 'application/vnd.linkedin.normalized+json+2.1',
    'csrf-token': session.jsession,
    'x-restli-protocol-version': '2.0.0',
    'x-li-lang': 'en_US',
    'x-li-track': '{"clientVersion":"1.13.25007","osName":"web"}',
    Referer: `https://www.linkedin.com/in/${profileId}/`,
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
  };

  let res = await request(apiPath, voyagerHeaders);

  // On auth failure, try a JSESSIONID refresh once and retry
  if (res.status === 302 || res.status === 401 || res.status === 403) {
    const refreshed = await tryRefreshJsession();
    if (refreshed) {
      voyagerHeaders['csrf-token'] = session.jsession;
      res = await request(apiPath, voyagerHeaders);
    }
  }

  if (res.status === 302 || res.status === 401 || res.status === 403) throw authError();
  if (res.status !== 200) throw new Error(`Voyager API returned HTTP ${res.status}`);

  let data;
  try { data = JSON.parse(res.body); }
  catch (e) { throw new Error('Failed to parse API response: ' + e.message); }

  return parseProfile(profileUrl, data);
}

// ── Helpers ────────────────────────────────────────────────────────────────────

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fmtDate(d) {
  if (!d) return null;
  return d.month ? `${MONTHS[d.month - 1]} ${d.year}` : String(d.year);
}

function fmtRange(dr) {
  if (!dr) return '';
  const s = fmtDate(dr.start) || '';
  const e = dr.end ? fmtDate(dr.end) : 'Present';
  return `${s} – ${e}`;
}

function parseProfile(url, data) {
  const included = data.included || [];
  const byType = suffix => included.filter(i => (i['$type'] || '').endsWith(suffix));

  // Use the URN from the response elements to find the exact queried profile,
  // not just the first Profile in included (which may be a suggested connection)
  const profileUrn = (data.data?.['*elements'] || [])[0];
  const profile = (profileUrn
    ? included.find(i => i.entityUrn === profileUrn)
    : null) || byType('profile.Profile')[0] || {};

  const geoUrn = profile.geoLocation?.['*geo'];
  const geo = included.find(i => i.entityUrn === geoUrn);
  const location = geo?.defaultLocalizedName || profile.locationName || '';

  const experience = byType('profile.Position').map(pos => ({
    title: pos.title || '',
    company: pos.companyName || '',
    duration: fmtRange(pos.dateRange),
    location: pos.geoLocationName || '',
    description: (pos.description || '').trim(),
  })).filter(e => e.title || e.company);

  const education = byType('profile.Education').map(edu => ({
    school: edu.schoolName || '',
    degree: [edu.degreeName, edu.fieldOfStudy].filter(Boolean).join(', '),
    dates: fmtRange(edu.dateRange),
  })).filter(e => e.school);

  const skills = byType('profile.Skill').map(s => s.name).filter(Boolean);

  return {
    url,
    name: `${profile.firstName || ''} ${profile.lastName || ''}`.trim(),
    headline: profile.headline || '',
    location,
    about: profile.summary || '',
    experience,
    education,
    skills,
  };
}

module.exports = { scrapeProfile, updateCookies };
