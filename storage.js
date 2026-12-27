'use strict';
/*
 * Storage layer — one small JSON document, two backends:
 *
 * 1. Production (Vercel): Neon Postgres over its SQL-over-HTTP endpoint.
 *    Set DATABASE_URL (or POSTGRES_URL) to the Neon connection string that
 *    the Vercel Marketplace integration injects. Zero dependencies: each
 *    query is a single HTTPS POST, no TCP pool to manage in serverless.
 *    The whole app state lives in one row (app_state id=1, data jsonb)
 *    with an optimistic-locking version column, so concurrent writes from
 *    two function instances retry instead of overwriting each other.
 *
 * 2. Local development / Docker / VPS: SQLite file (node:sqlite) holding
 *    the same JSON document. A legacy relational DB from earlier versions
 *    is imported automatically on first load.
 *
 * On Vercel without DATABASE_URL we fail closed instead of silently using
 * ephemeral disk that would lose data.
 */
const fs = require('node:fs');
const path = require('node:path');

function emptyState() {
  return {
    nextTaskId: 1, nextScriptId: 1, nextReviewId: 1, nextFeedbackId: 1,
    days: {}, tasks: [], scripts: [], metrics: {}, reviews: [], feedbackMessages: [],
  };
}
function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const state = { ...emptyState(), ...s };
  if (!state.days || typeof state.days !== 'object') state.days = {};
  if (!state.metrics || typeof state.metrics !== 'object') state.metrics = {};
  for (const k of ['tasks', 'scripts', 'reviews', 'feedbackMessages']) if (!Array.isArray(state[k])) state[k] = [];
  for (const [k, rows] of [['nextTaskId', state.tasks], ['nextScriptId', state.scripts], ['nextReviewId', state.reviews], ['nextFeedbackId', state.feedbackMessages]]) {
    const maxId = rows.reduce((m, r) => Math.max(m, Number(r && r.id) || 0), 0);
    if (!Number.isFinite(state[k]) || state[k] <= maxId) state[k] = maxId + 1;
  }
  return state;
}

// ---------- Neon Postgres over HTTP ----------
function neonEndpoint(connectionString) {
  if (process.env.NEON_SQL_ENDPOINT) return process.env.NEON_SQL_ENDPOINT;
  const host = new URL(connectionString).hostname.replace(/-pooler(?=\.)/, '');
  return `https://${host}/sql`;
}

function createPostgresStore(connectionString) {
  const endpoint = neonEndpoint(connectionString);
  let initialized = false;

  async function query(sql, params = []) {
    let res;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Neon-Connection-String': connectionString,
        },
        body: JSON.stringify({ query: sql, params }),
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      throw new Error(`Cannot reach Neon Postgres (${err.message}). Check DATABASE_URL.`);
    }
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* handled below */ }
    if (!res.ok) {
      const msg = (data && (data.message || data.error)) || text.slice(0, 300);
      throw new Error(`Neon Postgres query failed (${res.status}): ${msg}`);
    }
    return data;
  }

  async function init() {
    if (initialized) return;
    await query(`CREATE TABLE IF NOT EXISTS app_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version BIGINT NOT NULL DEFAULT 0,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    initialized = true;
  }

  return {
    kind: 'postgres',
    async load() {
      await init();
      const { rows } = await query('SELECT version, data FROM app_state WHERE id = 1');
      if (!rows || rows.length === 0) return { state: emptyState(), version: 0 };
      return { state: normalizeState(rows[0].data), version: Number(rows[0].version) };
    },
    // Returns true if saved, false on version conflict (caller retries).
    async save(state, expectedVersion) {
      await init();
      const { rows } = await query(
        `INSERT INTO app_state (id, version, data, updated_at)
         VALUES (1, $1, $2::jsonb, now())
         ON CONFLICT (id) DO UPDATE
           SET version = EXCLUDED.version, data = EXCLUDED.data, updated_at = now()
           WHERE app_state.version = $3
         RETURNING version`,
        [expectedVersion + 1, JSON.stringify(state), expectedVersion],
      );
      return Boolean(rows && rows.length === 1);
    },
  };
}

// ---------- SQLite (local / Docker / VPS) ----------
function createSqliteStore(dbPath) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS app_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL DEFAULT 0,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  function importLegacy() {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('days','tasks','scripts','metrics','reviews')",
    ).all().map((r) => r.name);
    if (!tables.includes('days')) return null;
    const state = emptyState();
    for (const d of db.prepare('SELECT * FROM days').all()) state.days[d.date] = d;
    if (tables.includes('tasks')) state.tasks = db.prepare('SELECT * FROM tasks ORDER BY id').all();
    if (tables.includes('scripts')) {
      const cols = db.prepare('PRAGMA table_info(scripts)').all().map((c) => c.name);
      state.scripts = db.prepare('SELECT * FROM scripts ORDER BY id').all().map((r) => ({
        target_duration: '', pinned_comment: '', ...r,
        ...(cols.includes('target_duration') ? {} : {}),
      }));
    }
    if (tables.includes('metrics')) {
      for (const m of db.prepare('SELECT * FROM metrics').all()) state.metrics[m.date] = m;
    }
    if (tables.includes('reviews')) state.reviews = db.prepare('SELECT * FROM reviews ORDER BY id').all();
    if (Object.keys(state.days).length === 0 && state.tasks.length === 0) return null;
    console.log('[storage] imported legacy SQLite tables into app_state document');
    return normalizeState(state);
  }

  return {
    kind: 'sqlite',
    async load() {
      const row = db.prepare('SELECT version, data FROM app_state WHERE id = 1').get();
      if (row) return { state: normalizeState(JSON.parse(row.data)), version: Number(row.version) };
      const legacy = importLegacy();
      return { state: legacy || emptyState(), version: 0 };
    },
    async save(state, expectedVersion) {
      const info = db.prepare(`
        INSERT INTO app_state (id, version, data, updated_at)
        VALUES (1, ?, ?, datetime('now'))
        ON CONFLICT(id) DO UPDATE
          SET version = excluded.version, data = excluded.data, updated_at = datetime('now')
          WHERE app_state.version = ?
      `).run(expectedVersion + 1, JSON.stringify(state), expectedVersion);
      return Number(info.changes) === 1;
    },
  };
}

function createStore() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
  if (url) {
    if (!/^postgres(ql)?:\/\//.test(url)) {
      throw new Error('DATABASE_URL must be a Neon Postgres connection string (postgresql://...)');
    }
    return createPostgresStore(url);
  }
  if (process.env.VERCEL || process.env.RENDER) {
    // Fail closed: ephemeral disk on Vercel/Render Free would silently lose data.
    const err = new Error(
      'DATABASE_URL is not set. Create a free Neon Postgres database, set its ' +
      'connection string as DATABASE_URL in the host environment, then redeploy.');
    err.status = 503;
    return {
      kind: 'unconfigured',
      async load() { throw err; },
      async save() { throw err; },
    };
  }
  const dbPath = process.env.DATABASE_PATH || path.join(__dirname, 'data', 'app.db');
  return createSqliteStore(dbPath);
}

module.exports = { createStore, emptyState, normalizeState };
