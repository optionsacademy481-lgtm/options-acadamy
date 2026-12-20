'use strict';
/* Smoke test: full API flow against (1) local SQLite and (2) a fake Neon
 * SQL-over-HTTP endpoint, so the Vercel/Postgres path is exercised without
 * real credentials. Run: npm test */
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ` ${extra}`}`);
  if (!cond) failures += 1;
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
const USERS = JSON.stringify([
  { username: 'ori', displayName: 'אורי', passwordHash: hashPassword('ori-test-pass') },
  { username: 'eran', displayName: 'ערן', passwordHash: hashPassword('eran-test-pass') },
]);

async function waitHealth(port) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (r.ok) return r.json();
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server on ${port} did not become healthy`);
}

async function runFlow(label, port, expectedStorage) {
  const base = `http://127.0.0.1:${port}`;
  const health = await waitHealth(port);
  check(`${label}: healthz storage=${expectedStorage}`, health.ok && health.storage === expectedStorage, JSON.stringify(health));

  const bad = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'ori', password: 'wrong' }),
  });
  check(`${label}: wrong login 401`, bad.status === 401);

  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'ori', password: 'ori-test-pass' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  check(`${label}: login ok + cookie`, login.status === 200 && cookie.startsWith('session='));

  const stateRes = await fetch(`${base}/api/state?date=2026-12-21`, { headers: { Cookie: cookie } });
  const state = await stateRes.json();
  check(`${label}: seed day 9 tasks / 2 short scripts`,
    state.tasks.length === 9 && state.scripts.length === 2 &&
    state.scripts.every((x) => x.targetDuration && x.pinnedComment),
    JSON.stringify({ t: state.tasks.length, s: state.scripts.length }));
  check(`${label}: week format targets (Insights mix)`,
    state.formatTargets.screen === 5 && state.formatTargets.provocative === 3 &&
    state.formatTargets.broll === 2 && state.formatTargets.interview === 2 &&
    state.formatTargets.carousel === 1 && state.formatTargets.rotation === 1 &&
    Object.values(state.formatTargets).reduce((a, b) => a + b, 0) === 14);
  check(`${label}: seed = midday reach bridge + evening screen, caption question`,
    state.scripts[0].format === 'broll' && state.scripts[0].publish_time === '12:30' &&
    state.scripts[1].format === 'screen' && state.scripts[1].publish_time === '19:30' &&
    state.scripts.every((x) => x.caption.includes('?')));
  check(`${label}: performance gate targets`,
    state.performanceTargets.skipRateMax === 65 && state.performanceTargets.avgWatchSecondsMin === 8 &&
    state.performanceTargets.savesPer1000Min === 3.5 && state.performanceTargets.followsPer1000Min === 1.4);

  // Concurrent writes to two different tasks must both land (optimistic lock).
  const [t1, t2] = state.tasks;
  const patch = (t, note) => fetch(`${base}/api/tasks/${t.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ status: 'done', note }),
  });
  const [r1, r2] = await Promise.all([patch(t1, 'בוצע א'), patch(t2, 'בוצע ב')]);
  check(`${label}: concurrent task patches`, r1.ok && r2.ok);

  const script = state.scripts[0];
  const sp = await fetch(`${base}/api/scripts/${script.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ status: 'published', skipRate: 58.4, avgWatchSeconds: 9.2, views: 10000, followers: 25, shares: 30, saves: 40, likes: 300, comments: 40, leads: 3 }),
  });
  const spBody = await sp.json();
  check(`${label}: script performance + followers/1000`,
    sp.ok && spBody.script.followersPer1000Views === 2.5, JSON.stringify(spBody.script));
  check(`${label}: skip/watch/saves fields + gates pass`,
    spBody.script.skip_rate === 58.4 && spBody.script.avg_watch_seconds === 9.2 &&
    spBody.script.savesPer1000Views === 4 && spBody.script.gates.passed === 4 &&
    spBody.script.gates.measured === 4, JSON.stringify(spBody.script.gates));
  const weekState = await (await fetch(`${base}/api/state?date=2026-12-21`, { headers: { Cookie: cookie } })).json();
  check(`${label}: week performance aggregates`,
    weekState.week.performance.avgSkipRate === 58.4 &&
    weekState.week.performance.avgWatchSeconds === 9.2 &&
    weekState.week.performance.savesPer1000Views === 4 &&
    weekState.week.performance.gatesPassed === 4,
    JSON.stringify(weekState.week.performance));

  const metrics = await fetch(`${base}/api/metrics`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ date: '2026-12-21', cold_leads: 5, followers: 25 }),
  });
  check(`${label}: metrics save`, metrics.ok);

  const csrf = await fetch(`${base}/api/metrics`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'https://evil.example' },
    body: JSON.stringify({ date: '2026-12-21' }),
  });
  check(`${label}: foreign Origin 403`, csrf.status === 403);

  const noKey = await fetch(`${base}/api/sync/state`);
  check(`${label}: sync without key 401`, noKey.status === 401);
  const syncHeaders = { Authorization: 'Bearer test-sync-key', 'Content-Type': 'application/json' };
  const day = {
    date: '2026-12-22', focus: 'מוקד', summary: '',
    tasks: [{ externalId: 'x1', owner: 'eran', title: 'משימת אתר', time: '16:00' }],
    scripts: [{ externalId: 's1', title: 'פרובוקטיבי', format: 'provocative', targetDuration: '15–25 שניות' }],
  };
  const sync1 = await fetch(`${base}/api/sync/day`, { method: 'POST', headers: syncHeaders, body: JSON.stringify(day) });
  check(`${label}: sync day`, sync1.ok);
  // Mark synced task done, re-sync same day: execution state must survive.
  const synced = await (await fetch(`${base}/api/state?date=2026-12-22`, { headers: { Cookie: cookie } })).json();
  await patch(synced.tasks[0], 'סומן');
  await fetch(`${base}/api/sync/day`, { method: 'POST', headers: syncHeaders, body: JSON.stringify(day) });
  const after = await (await fetch(`${base}/api/state?date=2026-12-22`, { headers: { Cookie: cookie } })).json();
  check(`${label}: re-sync preserves status/note`,
    after.tasks[0].status === 'done' && after.tasks[0].note === 'סומן' && after.tasks.length === 1);

  const review = await fetch(`${base}/api/sync/review`, {
    method: 'POST', headers: syncHeaders,
    body: JSON.stringify({ externalId: 'rev-1', weekStart: '2026-12-20', title: 'בדק', body: 'טקסט' }),
  });
  const syncState = await (await fetch(
    `${base}/api/sync/state?from=2026-12-20&to=2026-12-26`, { headers: syncHeaders })).json();
  check(`${label}: sync review + state`,
    review.ok && syncState.days.length >= 2 && syncState.reviews.length === 1);

  const home = await fetch(`${base}/`);
  const html = await home.text();
  check(`${label}: static PWA served`, home.ok && html.includes('dir="rtl"'));
}

function startApp(port, extraEnv) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1',
      SESSION_SECRET: 'test-session-secret', SYNC_API_KEY: 'test-sync-key',
      APP_USERS_JSON: USERS, SEED_DEMO: 'true', ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => process.stderr.write(`[app ${port}] ${d}`));
  return child;
}

// Fake Neon SQL-over-HTTP endpoint implementing only our three queries.
function startFakeNeon() {
  let row = null; // {version, data}
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const { query, params } = JSON.parse(raw || '{}');
      const reply = (rows) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ rows, rowCount: rows.length, command: 'OK', fields: [] }));
      };
      if (!req.headers['neon-connection-string']) {
        res.writeHead(400); return res.end(JSON.stringify({ message: 'missing connection string' }));
      }
      if (/CREATE TABLE/.test(query)) return reply([]);
      if (/SELECT version, data/.test(query)) return reply(row ? [row] : []);
      if (/INSERT INTO app_state/.test(query)) {
        const [newVersion, data, expected] = params;
        if (!row || Number(row.version) === Number(expected)) {
          row = { version: newVersion, data: JSON.parse(data) };
          return reply([{ version: newVersion }]);
        }
        return reply([]); // version conflict
      }
      res.writeHead(400); return res.end(JSON.stringify({ message: `unknown query: ${query}` }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-test-'));
  const children = [];
  let neon = null;
  try {
    children.push(startApp(3411, { DATABASE_PATH: path.join(tmp, 'app.db'), DATABASE_URL: '', POSTGRES_URL: '', VERCEL: '' }));
    await runFlow('sqlite', 3411, 'sqlite');

    neon = await startFakeNeon();
    const neonPort = neon.address().port;
    children.push(startApp(3412, {
      DATABASE_URL: 'postgresql://user:pass@ep-test-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require',
      NEON_SQL_ENDPOINT: `http://127.0.0.1:${neonPort}/sql`,
      VERCEL: '1',
    }));
    await runFlow('postgres', 3412, 'postgres');
  } catch (err) {
    console.error(err);
    failures += 1;
  } finally {
    for (const c of children) c.kill();
    if (neon) neon.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})();
