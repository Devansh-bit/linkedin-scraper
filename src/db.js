const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.POSTGRES_URL });

const TTL_DAYS = parseInt(process.env.CACHE_TTL_DAYS || '7', 10);

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS profiles (
      id         SERIAL PRIMARY KEY,
      url        TEXT UNIQUE NOT NULL,
      data       JSONB NOT NULL,
      scraped_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function getProfile(url) {
  const { rows } = await pool.query(
    `SELECT data, scraped_at FROM profiles
     WHERE url = $1
       AND scraped_at > NOW() - INTERVAL '${TTL_DAYS} days'`,
    [url]
  );
  return rows[0] || null;
}

async function upsertProfile(url, data) {
  const { rows } = await pool.query(
    `INSERT INTO profiles (url, data, scraped_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (url) DO UPDATE
       SET data = EXCLUDED.data,
           scraped_at = NOW()
     RETURNING scraped_at`,
    [url, JSON.stringify(data)]
  );
  return rows[0].scraped_at;
}

async function deleteProfile(url) {
  const { rowCount } = await pool.query(
    'DELETE FROM profiles WHERE url = $1',
    [url]
  );
  return rowCount > 0;
}

module.exports = { init, getProfile, upsertProfile, deleteProfile };
