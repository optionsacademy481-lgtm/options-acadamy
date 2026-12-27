'use strict';
/*
 * Options Academy — private shared app for Ori & Eran.
 * Zero external dependencies. Serves the PWA in ./public plus JSON APIs
 * for the browser and for Muse sync. Storage: Neon Postgres over HTTP on
 * Vercel (DATABASE_URL), SQLite file locally / on a VPS. See storage.js.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStore } = require('./storage');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

let SESSION_SECRET = process.env.SESSION_SECRET || '';
if (!SESSION_SECRET) {
  SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[warn] SESSION_SECRET not set — using an ephemeral secret; sessions reset on restart.');
}
const SYNC_API_KEY = process.env.SYNC_API_KEY || '';
if (!SYNC_API_KEY) console.warn('[warn] SYNC_API_KEY not set — /api/sync/* is disabled.');

// ---------- users ----------
function loadUsers() {
  const raw = process.env.APP_USERS_JSON || '[]';
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error('APP_USERS_JSON is not valid JSON'); }
  if (!Array.isArray(parsed)) throw new Error('APP_USERS_JSON must be a JSON array');
  return parsed
    .filter((u) => u && u.username && u.passwordHash)
    .map((u) => ({
      username: String(u.username),
      displayName: String(u.displayName || u.username),
      passwordHash: String(u.passwordHash),
    }));
}
const USERS = loadUsers();
if (USERS.length === 0) console.warn('[warn] No users configured in APP_USERS_JSON — nobody can log in. See README.');

// scrypt$<saltHex>$<hashHex>, N=16384 r=8 p=1 keylen=64
function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (!salt.length || !expected.length) return false;
  const actual = crypto.scryptSync(String(password), salt, expected.length, { N: 16384, r: 8, p: 1 });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// ---------- storage ----------
const store = createStore();
console.log(`[storage] backend: ${store.kind}`);

// Read current state (fresh from the backend, so serverless instances
// never serve stale data).
async function readState() {
  const { state } = await store.load();
  return state;
}
// Apply a mutation with optimistic locking: reload + reapply on conflict,
// so simultaneous writes (Ori + Eran, or Muse sync) never clobber.
async function mutate(fn) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { state, version } = await store.load();
    const result = fn(state);
    if (await store.save(state, version)) return result;
  }
  throw httpError(409, 'write conflict, please retry');
}

// Insights (96 reels): median 1,439 views, median Skip 76.8%. Skip <65%
// -> median 2,823 views and 1.39 follows/1K; Skip >80% -> 960 and 0.19/1K.
// Screen/option-chain demos are the follower engine (2.36 follows/1K);
// meme/text brings views but only 0.23/1K. Mindset/animation fail.
// Weekly mix (14): 5 screen/strategy, 3 provocative ranking with a number,
// 2 B-roll/meme with a bridge to the series, 2 short interviews,
// 1 weekly-list carousel (saves), 1 selfie/outdoor/news/proof rotation.
// Midday = reach, evening = screen/followers. Captions end with a question.
const FORMAT_TARGETS = { screen: 5, provocative: 3, broll: 2, interview: 2, carousel: 1, rotation: 1 };
const FORMAT_ALIASES = {
  educational: 'screen', screen_strategy: 'screen', strategy: 'screen', chain: 'screen',
  meme: 'broll', selfie: 'rotation', outdoor: 'rotation', selfie_outdoor: 'rotation',
  news: 'rotation', proof: 'rotation', market_news: 'rotation', news_proof: 'rotation',
};
const normalizeFormat = (f) => FORMAT_ALIASES[f] || f;
// Per-video gate targets from the Insights analysis.
const PERFORMANCE_TARGETS = {
  skipRateMax: 65,          // Skip % must stay under 65
  avgWatchSecondsMin: 8,    // average watch time at least 8s
  savesPer1000Min: 3.5,     // saves per 1,000 views
  followsPer1000Min: 1.4,   // new followers per 1,000 views
};
const OWNERS = ['ori', 'eran', 'together'];

// ---------- helpers ----------
const nowIso = () => new Date().toISOString();
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
function todayLocal() {
  // Asia/Jerusalem "today" regardless of server timezone.
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}
function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekRange(dateStr) {
  // Sunday..Saturday week containing dateStr.
  const d = new Date(`${dateStr}T12:00:00Z`);
  const from = addDays(dateStr, -d.getUTCDay());
  return { from, to: addDays(from, 6) };
}
function cleanInt(v, max = 100000000) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : 0;
}
function cleanNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}
function cleanDecimal(v, max = 100000) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n * 100) / 100)) : 0;
}
const per1000 = (num, views) => (views > 0 ? Math.round((num / views) * 1000 * 100) / 100 : 0);
function cleanStr(v, max = 20000) { return String(v ?? '').slice(0, max); }
function slugId(prefix, title) {
  const h = crypto.createHash('sha256').update(String(title)).digest('hex').slice(0, 12);
  return `${prefix}-${h}`;
}

function rowTask(r) { return r && { ...r, durationMin: r.duration_min, externalId: r.external_id, sortOrder: r.sort_order }; }
function rowScript(r) {
  if (!r) return r;
  const views = Number(r.views) || 0;
  const skipRate = Number(r.skip_rate) || 0;
  const avgWatchSeconds = Number(r.avg_watch_seconds) || 0;
  const followersPer1000Views = per1000(Number(r.followers) || 0, views);
  const savesPer1000Views = per1000(Number(r.saves) || 0, views);
  const sharesPer1000Views = per1000(Number(r.shares) || 0, views);
  // Gate checks: null = no data yet, true/false once measured.
  const gates = {
    skipRate: skipRate > 0 ? skipRate < PERFORMANCE_TARGETS.skipRateMax : null,
    avgWatchSeconds: avgWatchSeconds > 0 ? avgWatchSeconds >= PERFORMANCE_TARGETS.avgWatchSecondsMin : null,
    savesPer1000: views > 0 ? savesPer1000Views >= PERFORMANCE_TARGETS.savesPer1000Min : null,
    followsPer1000: views > 0 ? followersPer1000Views >= PERFORMANCE_TARGETS.followsPer1000Min : null,
  };
  const gateValues = Object.values(gates);
  gates.passed = gateValues.filter((v) => v === true).length;
  gates.measured = gateValues.filter((v) => v !== null).length;
  return { ...r, skip_rate: skipRate, avg_watch_seconds: avgWatchSeconds,
           externalId: r.external_id, publishTime: r.publish_time, sortOrder: r.sort_order,
           targetDuration: r.target_duration, pinnedComment: r.pinned_comment,
           skipRate, avgWatchSeconds, followersPer1000Views, savesPer1000Views,
           sharesPer1000Views, gates };
}

function getDayState(state, date) {
  const day = state.days[date] || null;
  const bySort = (a, b) =>
    (a.sort_order - b.sort_order) ||
    String(a.time || a.publish_time || '').localeCompare(String(b.time || b.publish_time || '')) ||
    (a.id - b.id);
  const tasks = state.tasks.filter((t) => t.date === date).sort(bySort).map(rowTask);
  const scripts = state.scripts.filter((x) => x.date === date).sort(bySort).map(rowScript);
  const metrics = state.metrics[date] || null;
  return { date, day, tasks, scripts, metrics };
}

function getWeekSummary(state, date) {
  const { from, to } = weekRange(date);
  const inWeek = (d) => d >= from && d <= to;
  const formats = {};
  for (const [fmt, target] of Object.entries(FORMAT_TARGETS)) formats[fmt] = { target, planned: 0, published: 0 };
  for (const r of state.scripts.filter((x) => inWeek(x.date))) {
    const fmt = normalizeFormat(r.format);
    if (!formats[fmt]) formats[fmt] = { target: 0, planned: 0, published: 0 };
    formats[fmt].planned += 1;
    if (r.status === 'published') formats[fmt].published += 1;
  }
  const tasks = { total: 0, done: 0, skipped: 0, open: 0, byOwner: {} };
  for (const o of OWNERS) tasks.byOwner[o] = { total: 0, done: 0 };
  for (const r of state.tasks.filter((t) => inWeek(t.date))) {
    tasks.total += 1;
    tasks[r.status] = (tasks[r.status] || 0) + 1;
    if (tasks.byOwner[r.owner]) {
      tasks.byOwner[r.owner].total += 1;
      if (r.status === 'done') tasks.byOwner[r.owner].done += 1;
    }
  }
  const sum = (rows, keys) => Object.fromEntries(
    keys.map((k) => [k, rows.reduce((acc, r) => acc + (Number(r[k]) || 0), 0)]));
  const m = sum(Object.values(state.metrics).filter((x) => inWeek(x.date)),
    ['cold_leads', 'calls_booked', 'hot_calls', 'sales_3000', 'sales_7000',
     'income', 'site_visits', 'site_inquiries', 'followers']);
  const weekScripts = state.scripts.filter((x) => inWeek(x.date));
  const perf = sum(weekScripts,
    ['views', 'likes', 'saves', 'shares', 'comments', 'leads', 'followers']);
  perf.followersPer1000Views = per1000(perf.followers, perf.views);
  perf.savesPer1000Views = per1000(perf.saves, perf.views);
  perf.sharesPer1000Views = per1000(perf.shares, perf.views);
  // Views-weighted Skip / watch time over measured videos only.
  const weighted = (key) => {
    const rows = weekScripts.filter((x) => (Number(x.views) || 0) > 0 && (Number(x[key]) || 0) > 0);
    const totalViews = rows.reduce((acc, x) => acc + Number(x.views), 0);
    return totalViews > 0
      ? Math.round(rows.reduce((acc, x) => acc + Number(x[key]) * Number(x.views), 0) / totalViews * 100) / 100
      : 0;
  };
  perf.avgSkipRate = weighted('skip_rate');
  perf.avgWatchSeconds = weighted('avg_watch_seconds');
  const measured = weekScripts.map(rowScript).filter((x) => x.gates.measured > 0);
  perf.gatesPassed = measured.reduce((acc, x) => acc + x.gates.passed, 0);
  perf.gatesMeasured = measured.reduce((acc, x) => acc + x.gates.measured, 0);
  perf.videosMeasured = measured.length;
  return { from, to, formats, tasks, metrics: m, performance: perf,
           performanceTargets: PERFORMANCE_TARGETS };
}

// Upsert a full day into state (Muse sync / seed). Never overwrites
// execution state (task status/note, script status/performance/note)
// of an existing external_id.
function upsertDayInto(state, payload) {
  const date = payload.date;
  if (!isDate(date)) throw httpError(400, 'date must be YYYY-MM-DD');
  const ts = nowIso();
  const existingDay = state.days[date];
  state.days[date] = {
    date,
    focus: cleanStr(payload.focus, 500),
    summary: cleanStr(payload.summary, 5000),
    created_at: (existingDay && existingDay.created_at) || ts,
    updated_at: ts,
  };

  if (payload.replace) {
    const keepTasks = new Set((payload.tasks || []).map((t) => t.externalId || t.external_id).filter(Boolean));
    const keepScripts = new Set((payload.scripts || []).map((x) => x.externalId || x.external_id).filter(Boolean));
    state.tasks = state.tasks.filter((x) => x.date !== date || keepTasks.has(x.external_id));
    state.scripts = state.scripts.filter((x) => x.date !== date || keepScripts.has(x.external_id));
  }

  (Array.isArray(payload.tasks) ? payload.tasks : []).forEach((t, i) => {
    if (!t || !t.title) return;
    const externalId = cleanStr(t.externalId || t.external_id || slugId('task', `${date}:${t.title}`), 200);
    const fields = {
      external_id: externalId, date,
      owner: OWNERS.includes(t.owner) ? t.owner : 'together',
      title: cleanStr(t.title, 500), details: cleanStr(t.details),
      why: cleanStr(t.why, 2000), time: cleanStr(t.time, 20),
      priority: ['high', 'normal', 'low'].includes(t.priority) ? t.priority : 'normal',
      duration_min: cleanInt(t.durationMin ?? t.duration_min, 1440),
      sort_order: cleanInt(t.sortOrder ?? i, 10000), updated_at: ts,
    };
    const idx = state.tasks.findIndex((x) => x.date === date && x.external_id === externalId);
    if (idx >= 0) state.tasks[idx] = { ...state.tasks[idx], ...fields };
    else state.tasks.push({ id: state.nextTaskId++, status: 'open', note: '', created_at: ts, ...fields });
  });

  (Array.isArray(payload.scripts) ? payload.scripts : []).forEach((x, i) => {
    if (!x || !x.title) return;
    const externalId = cleanStr(x.externalId || x.external_id || slugId('script', `${date}:${x.title}`), 200);
    const fields = {
      external_id: externalId, date,
      title: cleanStr(x.title, 500), format: cleanStr(x.format || 'educational', 50),
      goal: cleanStr(x.goal, 500), publish_time: cleanStr(x.publishTime || x.publish_time, 20),
      hook: cleanStr(x.hook, 2000), body: cleanStr(x.body),
      filming: cleanStr(x.filming || x.shooting),
      caption: cleanStr(x.caption, 5000), cta: cleanStr(x.cta, 1000),
      target_duration: cleanStr(x.targetDuration || x.target_duration || x.targetLength, 100),
      pinned_comment: cleanStr(x.pinnedComment || x.pinned_comment || x.pinned, 1000),
      sort_order: cleanInt(x.sortOrder ?? i, 10000), updated_at: ts,
    };
    const idx = state.scripts.findIndex((y) => y.date === date && y.external_id === externalId);
    if (idx >= 0) state.scripts[idx] = { ...state.scripts[idx], ...fields };
    else {
      state.scripts.push({
        id: state.nextScriptId++, status: 'idea', views: 0, likes: 0, comments: 0,
        saves: 0, shares: 0, followers: 0, leads: 0, skip_rate: 0, avg_watch_seconds: 0,
        note: '', created_at: ts, ...fields,
      });
    }
  });
  return getDayState(state, date);
}

// ---------- seed (demo day, only on empty DB + SEED_DEMO=true) ----------
function seedPayload() {
  return {
    date: '2026-12-21',
    focus: 'משימה אחת: צפיות ועוקבים. צהריים לחשיפה עם גשר לסדרה, ערב למסך/שרשרת אופציות — מנוע העוקבים.',
    summary: 'יעדי שער לכל סרטון: Skip מתחת ל־65%, זמן צפייה ממוצע לפחות 8 שניות, לפחות 3.5 שמירות ולפחות 1.4 עוקבים לכל 1,000 צפיות. כיתוב מסתיים בשאלה. בלי מיינדסט ובלי אנימציה.',
    tasks: [
      { externalId: 'd1-together-goals', owner: 'together', time: '09:00', durationMin: 30, priority: 'high',
        title: 'קביעת יעדי שבוע יחד',
        details: 'יעד ראשון: Skip מתחת ל־65% וזמן צפייה לפחות 8 שניות, אחר כך עוקבים לכל 1,000 צפיות. יחס שבועי 14: 5 מסך/אסטרטגיה, 3 פרובוקטיבי דירוג עם מספר, 2 B-roll/מם עם גשר, 2 ראיון קצר, 1 קרוסלת רשימה שבועית, 1 סלפי/חוץ/חדשות/הוכחה.',
        why: 'בלי יעד מספרי אי אפשר לדעת בבדק הבית מה עבד.' },
      { externalId: 'd1-together-filming', owner: 'together', time: '10:30', durationMin: 45, priority: 'high',
        title: 'בלוק צילום קצר: B-roll חשיפה + הדגמת מסך/שרשרת',
        details: 'אורי מדבר, ערן על המצלמה. שלושה טייקים להוק ב־3 השניות הראשונות של כל סרטון — שם נופל ה־Skip. למסך: שרשרת אופציות מוכנה מראש עם מספר אחד מודגש. אם טייק עובר את אורך היעד — חותכים.',
        why: 'צילום בבלוק אחד חוסך זמן ומבטיח שני פרסומים היום.' },
      { externalId: 'd1-eran-publish1', owner: 'eran', time: '12:30', durationMin: 45, priority: 'high',
        title: 'עריכה ופרסום סרטון 1 (B-roll חשיפה עם גשר, 7–15 שניות)',
        details: 'טקסט ענק מהפריים הראשון, חיתוך כל 1–2 שניות, ובסוף גשר מפורש לסדרת המסך של הערב כדי שצפיות יהפכו לעוקבים. כיתוב עם שאלה ותגובה נעוצה. לענות לתגובות בשעה הראשונה.',
        why: 'מם/טקסט מביא צפיות אבל רק 0.23 עוקבים ל־1K; בלי גשר לסדרה החשיפה לא הופכת לעוקבים.' },
      { externalId: 'd1-eran-cold-calls', owner: 'eran', time: '14:00', durationMin: 90, priority: 'high',
        title: 'שיחות ללידים קרים שהורידו מדריך',
        details: 'לכל ליד: סטטוס, צעד הבא ותאריך. מי שמתעניין — לקבוע שיחה עם אורי. לרשום בסוף כמה שיחות נקבעו.',
        why: 'המשפך מתחיל כאן; בלי מעקב לידים מתקררים.' },
      { externalId: 'd1-eran-website', owner: 'eran', time: '16:00', durationMin: 60, priority: 'high',
        title: 'משימת אתר: הסרת טענת ה־90% הלא־מבוססת ומדידת פניות',
        details: 'ב-options-academy.com להסיר או לבסס את טענת אסטרטגיות עם 90% הצלחה: בלי מדגם, תקופה והקשר סיכון היא לא נשארת באתר. צילום לפני/אחרי, בדיקת מובייל, ורישום כניסות ופניות מהאתר היום.',
        why: 'טענת הצלחה בלי הקשר פוגעת באמון ועלולה להישמע כהבטחה; הסרה ומדידה הן שיפור אתר מדיד ליום אחד.' },
      { externalId: 'd1-ori-hot-calls', owner: 'ori', time: '14:00', durationMin: 90, priority: 'high',
        title: 'שיחות ללידים חמים',
        details: 'להציג קודם את ההצעה המועדפת (7,000 + מע״מ), לרשום התנגדויות מילה במילה — הן חומר לתסריטי הראיון הבאים.',
        why: 'הכנסה מגיעה מהשיחות האלה; ההתנגדויות משפרות את השיווק.' },
      { externalId: 'd1-ori-material', owner: 'ori', time: '16:00', durationMin: 60, priority: 'normal',
        title: 'הכנת חומר לימודי / מצגת למפגש הקרוב',
        details: 'דוגמה מספרית אחת פשוטה למתחילים שתשמש גם בסרטון לימודי השבוע.',
        why: 'חומר טוב לתלמידים הוא גם חומר טוב לתוכן.' },
      { externalId: 'd1-eran-publish2', owner: 'eran', time: '19:30', durationMin: 45, priority: 'high',
        title: 'עריכה ופרסום סרטון 2 (מסך/שרשרת אופציות, 25–40 שניות)',
        details: 'מסך שרשרת בפריים הראשון עם מניה מוכרת ומספר אחד מודגש, זום על הפרמיה, כיתוב עם שאלה ותגובה נעוצה. מענה לתגובות בשעה הראשונה ורישום Skip וזמן צפייה מה־Insights.',
        why: 'הדגמת מסך/שרשרת היא מנוע העוקבים: 2.36 עוקבים ל־1K, והמנצחים הגדולים בעמוד היו IV ו־8 כללים, Wheel ו־Short Put על מסך.' },
      { externalId: 'd1-together-pipeline', owner: 'together', time: '17:00', durationMin: 30, priority: 'normal',
        title: 'בדק פייפליין משותף ורישום מדדים',
        details: 'עוברים על הלידים ומסמנים ביצוע. לכל סרטון מזינים מה־Insights: Skip, זמן צפייה ממוצע, צפיות, עוקבים, שיתופים, שמירות, לייקים, תגובות ולידים — ובודקים את יעדי השער.',
        why: 'המערכת לומדת רק ממה שנרשם.' },
    ],
    scripts: [
      { externalId: 'd1-script-broll-cost', title: 'המשכורת נכנסה ב־09:00, המשכנתא בלעה ב־09:01',
        format: 'broll', goal: 'חשיפה בצהריים + גשר לסדרת המסך', publishTime: '12:30', targetDuration: '7–15 שניות',
        hook: 'טקסט ענק בפריים הראשון: "המשכורת נכנסה ב־09:00. המשכנתא בלעה ב־09:01."',
        body: [
          '0–3 שניות: אורי מסתכל על הטלפון, טקסט: "המשכורת נכנסה ב־09:00."',
          '3–6 שניות: חיתוך חד, טקסט: "המשכנתא בלעה ב־09:01."',
          '6–12 שניות (גשר לסדרה): אורי למצלמה: "בערב אני מראה על המסך איך נראית הגנה על תיק, עם מספר אמיתי מהשרשרת. תעקבו כדי לא לפספס." לופ להתחלה.',
        ].join('\n'),
        filming: 'B-roll בלי דיבור ארוך, רק טקסט ומוזיקה. חיתוך כל 1–3 שניות, טקסט קריא בלי סאונד. המטרה: Skip מתחת ל־65% וגשר ברור לסרטון המסך של 19:30.',
        caption: 'המשכורת נכנסה ב־09:00, המשכנתא בלעה ב־09:01. בערב מראה על המסך איך מגנים על תיק. מה בולע לכם את המשכורת קודם — משכנתא, סופר או דלק?',
        cta: 'שאלה בתגובות + מעקב לסדרת המסך של הערב.',
        pinnedComment: 'מה בולע קודם: משכנתא, סופר או דלק? וב־19:30 המסך — מי נשאר לראות?' },
      { externalId: 'd1-script-screen-shortput', title: 'על המסך: כמה מקבלים על התחייבות לקנות אפל בירידה?',
        format: 'screen', goal: 'עוקבים בערב — הדגמת מסך/שרשרת', publishTime: '19:30', targetDuration: '25–40 שניות',
        hook: 'פריים ראשון: שרשרת אופציות של אפל על המסך, פרמיה מודגשת בעיגול. אורי: "המספר הזה הוא לא כסף חינם."',
        body: [
          '0–4 שניות (מסך + אורי): "המספר הזה הוא לא כסף חינם. זו פרמיה על התחייבות."',
          '4–15 שניות (זום על השרשרת): "בדוגמה היפותטית: מוכרים פוט על אפל, מקבלים 180 דולר פרמיה היום."',
          '15–28 שניות: "אם אפל יורדת מתחת למחיר שבחרתם, אתם קונים 100 מניות. לכן בוחרים רק מחיר שבאמת רוצים, עם מזומן בצד."',
          '28–35 שניות (סיכון + שאלה): "ואם המניה ממשיכה ליפול, ההפסד גדל. הייתם קונים אפל בירידה, או רק רודפים אחרי פרמיה?"',
        ].join('\n'),
        filming: 'מסך שרשרת אמיתי מהמערכת, מספר אחד מודגש, זום בכל מעבר. אורי בקטן בפינה או קול על המסך. בלי נתוני חשבון אישיים ובלי הבטחת רווח; המספרים בדוגמה היפותטית. יעד: Skip מתחת ל־65%, זמן צפייה 8 שניות ומעלה.',
        caption: 'פרמיה בלי להבין התחייבות היא לא אסטרטגיה. הייתם קונים 100 מניות אפל בירידה, כן או לא? לימודי בלבד, לא ייעוץ.',
        cta: 'שאלת כן/לא בתגובות + מעקב לסדרת המסך. מילת מפתח רק אם זה הסרטון הקונקרטי החזק של היום.',
        pinnedComment: 'הייתם קונים 100 מניות אפל בירידה — כן או לא? תכתבו מילה אחת.' },
    ],
  };
}
let seedPromise = null;
function ensureSeeded() {
  if (process.env.SEED_DEMO !== 'true') return Promise.resolve();
  if (!seedPromise) {
    seedPromise = mutate((state) => {
      if (Object.keys(state.days).length > 0) return false;
      upsertDayInto(state, seedPayload());
      console.log('[seed] demo day 2026-12-21 inserted');
      return true;
    }).catch((err) => { seedPromise = null; throw err; });
  }
  return seedPromise;
}

// ---------- auth / session ----------
function signSession(username) {
  const payload = Buffer.from(JSON.stringify({ u: username, exp: Date.now() + SESSION_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function readSession(req) {
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/(?:^|;\s*)session=([^;]+)/);
  if (!match) return null;
  const [payload, sig] = match[1].split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.u || data.exp < Date.now()) return null;
    const user = USERS.find((u) => u.username === data.u);
    return user ? { username: user.username, displayName: user.displayName } : null;
  } catch { return null; }
}
function sessionCookie(req, value, maxAgeSec) {
  const secure = IS_PROD || req.headers['x-forwarded-proto'] === 'https';
  return `session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

const loginAttempts = new Map(); // ip -> {count, resetAt}
function loginAllowed(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || rec.resetAt < now) { loginAttempts.set(ip, { count: 0, resetAt: now + 15 * 60 * 1000 }); return true; }
  return rec.count < 10;
}
function loginFailed(ip) {
  const rec = loginAttempts.get(ip) || { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
  rec.count += 1;
  loginAttempts.set(ip, rec);
}

// ---------- http plumbing ----------
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...extraHeaders });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) { reject(httpError(413, 'body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(httpError(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}
function checkCsrf(req) {
  const origin = req.headers.origin;
  if (origin) {
    let originHost = '';
    try { originHost = new URL(origin).host; } catch { throw httpError(403, 'bad origin'); }
    if (originHost !== req.headers.host) throw httpError(403, 'origin mismatch');
  }
}
function requireUser(req) {
  const user = readSession(req);
  if (!user) throw httpError(401, 'not logged in');
  return user;
}
function requireSyncKey(req) {
  if (!SYNC_API_KEY) throw httpError(503, 'sync disabled: SYNC_API_KEY not set');
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const a = Buffer.from(token); const b = Buffer.from(SYNC_API_KEY);
  if (!token || a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw httpError(401, 'bad sync key');
}

// ---- public feedback chat (script-library corrections) ----
const feedbackHits = new Map(); // ip -> [timestamps]
function feedbackAllowed(ip) {
  const now = Date.now();
  const hits = (feedbackHits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (hits.length >= 20) { feedbackHits.set(ip, hits); return false; }
  hits.push(now); feedbackHits.set(ip, hits);
  if (feedbackHits.size > 5000) feedbackHits.clear();
  return true;
}
function ensureFeedback(state) {
  if (!Array.isArray(state.feedbackMessages)) state.feedbackMessages = [];
  if (!Number.isFinite(state.nextFeedbackId) || state.nextFeedbackId < 1) {
    state.nextFeedbackId = state.feedbackMessages.reduce((m, r) => Math.max(m, Number(r && r.id) || 0), 0) + 1;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.ico': 'image/x-icon',
};
function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    // SPA fallback for unknown non-API paths
    const index = path.join(PUBLIC_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    return res.end(fs.readFileSync(index));
  }
  const ext = path.extname(filePath);
  const cache = rel === 'sw.js' || rel === 'index.html' ? 'no-cache' : 'public, max-age=3600';
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
  res.end(fs.readFileSync(filePath));
}

async function handler(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'self'; frame-ancestors 'none'");
  if (IS_PROD || process.env.VERCEL) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  try {
    if (p === '/healthz') {
      // Also verifies storage is reachable/configured (catches missing
      // DATABASE_URL on Vercel immediately after deploy).
      await readState();
      return sendJson(res, 200, { ok: true, storage: store.kind, time: nowIso() });
    }

    if (p === '/api/login' && req.method === 'POST') {
      checkCsrf(req);
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
      if (!loginAllowed(ip)) throw httpError(429, 'too many login attempts, try again later');
      const { username, password } = await readBody(req);
      const user = USERS.find((u) => u.username === String(username || ''));
      // Verify against a dummy hash too, to avoid user-enumeration timing.
      const ok = user
        ? verifyPassword(password || '', user.passwordHash)
        : verifyPassword(password || '', `scrypt$${'00'.repeat(16)}$${'00'.repeat(64)}`);
      if (!user || !ok) { loginFailed(ip); throw httpError(401, 'שם משתמש או סיסמה שגויים'); }
      loginAttempts.delete(ip);
      return sendJson(res, 200,
        { user: { username: user.username, displayName: user.displayName } },
        { 'Set-Cookie': sessionCookie(req, signSession(user.username), Math.floor(SESSION_TTL_MS / 1000)) });
    }

    if (p === '/api/logout' && req.method === 'POST') {
      checkCsrf(req);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
    }

    if (p === '/api/me' && req.method === 'GET') {
      const user = readSession(req);
      return sendJson(res, 200, { user });
    }

    // ---- public feedback chat page + message intake ----
    if (p === '/feedback-chat' && req.method === 'GET') {
      return serveStatic(req, res, '/feedback-chat.html');
    }
    if (p === '/api/feedback' && req.method === 'POST') {
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
      if (!feedbackAllowed(ip)) throw httpError(429, 'יותר מדי הודעות, נסה שוב עוד כמה דקות');
      const body = await readBody(req);
      const text = cleanStr(body && body.text, 4000).trim();
      if (!text) throw httpError(400, 'empty message');
      const msg = await mutate((state) => {
        ensureFeedback(state);
        const row = { id: state.nextFeedbackId++, text, created_at: nowIso(), processed: false };
        state.feedbackMessages.push(row);
        if (state.feedbackMessages.length > 1000) {
          state.feedbackMessages = state.feedbackMessages.slice(-1000);
        }
        return { ...row };
      });
      return sendJson(res, 201, { ok: true, id: msg.id });
    }

    // ---- Muse sync API (Bearer SYNC_API_KEY) ----
    if (p.startsWith('/api/sync/')) {
      requireSyncKey(req);
      await ensureSeeded();
      if (p === '/api/sync/state' && req.method === 'GET') {
        const from = isDate(url.searchParams.get('from')) ? url.searchParams.get('from') : addDays(todayLocal(), -7);
        const to = isDate(url.searchParams.get('to')) ? url.searchParams.get('to') : addDays(todayLocal(), 7);
        const state = await readState();
        const inRange = (d) => d >= from && d <= to;
        const dates = [...new Set([
          ...Object.keys(state.days), ...Object.keys(state.metrics),
          ...state.tasks.map((t) => t.date), ...state.scripts.map((x) => x.date),
        ].filter(inRange))].sort();
        const reviews = state.reviews
          .filter((r) => inRange(r.week_start))
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        return sendJson(res, 200, { from, to, days: dates.map((d) => getDayState(state, d)), reviews });
      }
      if (p === '/api/sync/day' && req.method === 'POST') {
        const body = await readBody(req);
        const day = await mutate((state) => upsertDayInto(state, body));
        return sendJson(res, 200, { ok: true, ...day });
      }
      if (p === '/api/sync/review' && req.method === 'POST') {
        const body = await readBody(req);
        const externalId = cleanStr(body.externalId || body.external_id || slugId('review', `${body.weekStart}:${body.title}`), 200);
        await mutate((state) => {
          const ts = nowIso();
          const fields = {
            external_id: externalId,
            week_start: cleanStr(body.weekStart || body.week_start, 20),
            title: cleanStr(body.title, 500), body: cleanStr(body.body, 50000), updated_at: ts,
          };
          const idx = state.reviews.findIndex((r) => r.external_id === externalId);
          if (idx >= 0) state.reviews[idx] = { ...state.reviews[idx], ...fields };
          else state.reviews.push({ id: state.nextReviewId++, created_at: ts, ...fields });
        });
        return sendJson(res, 200, { ok: true, externalId });
      }
      if (p === '/api/sync/feedback' && req.method === 'GET') {
        const state = await readState();
        ensureFeedback(state);
        const onlyNew = url.searchParams.get('processed') !== 'all';
        const messages = state.feedbackMessages
          .filter((m) => !onlyNew || !m.processed)
          .sort((a, b) => a.id - b.id);
        return sendJson(res, 200, { ok: true, messages });
      }
      if (p === '/api/sync/feedback/processed' && req.method === 'POST') {
        const body = await readBody(req);
        const ids = new Set((Array.isArray(body && body.ids) ? body.ids : []).map(Number));
        const marked = await mutate((state) => {
          ensureFeedback(state);
          let n = 0;
          for (const m of state.feedbackMessages) {
            if (ids.has(m.id) && !m.processed) { m.processed = true; m.processed_at = nowIso(); n += 1; }
          }
          return n;
        });
        return sendJson(res, 200, { ok: true, marked });
      }
      throw httpError(404, 'unknown sync endpoint');
    }

    // ---- browser API (session cookie) ----
    if (p.startsWith('/api/')) {
      const user = requireUser(req);
      if (req.method !== 'GET') checkCsrf(req);
      await ensureSeeded();

      if (p === '/api/state' && req.method === 'GET') {
        const date = isDate(url.searchParams.get('date')) ? url.searchParams.get('date') : todayLocal();
        const state = await readState();
        const latestReview = [...state.reviews]
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] || null;
        return sendJson(res, 200, {
          user, ...getDayState(state, date), week: getWeekSummary(state, date),
          metricsHistory: Object.values(state.metrics).sort((a, b) => String(a.date).localeCompare(String(b.date))),
          latestReview, formatTargets: FORMAT_TARGETS, performanceTargets: PERFORMANCE_TARGETS,
        });
      }

      const taskMatch = p.match(/^\/api\/tasks\/(\d+)$/);
      if (taskMatch && req.method === 'PATCH') {
        const body = await readBody(req);
        const id = Number(taskMatch[1]);
        const task = await mutate((state) => {
          const existing = state.tasks.find((t) => t.id === id);
          if (!existing) throw httpError(404, 'task not found');
          if (['open', 'done', 'skipped'].includes(body.status)) existing.status = body.status;
          if (body.note !== undefined) existing.note = cleanStr(body.note, 5000);
          existing.updated_at = nowIso();
          return rowTask({ ...existing });
        });
        return sendJson(res, 200, { ok: true, task });
      }

      const scriptMatch = p.match(/^\/api\/scripts\/(\d+)$/);
      if (scriptMatch && req.method === 'PATCH') {
        const body = await readBody(req);
        const id = Number(scriptMatch[1]);
        const script = await mutate((state) => {
          const existing = state.scripts.find((x) => x.id === id);
          if (!existing) throw httpError(404, 'script not found');
          if (['idea', 'filmed', 'published'].includes(body.status)) existing.status = body.status;
          if (body.note !== undefined) existing.note = cleanStr(body.note, 5000);
          for (const k of ['views', 'likes', 'comments', 'saves', 'shares', 'followers', 'leads']) {
            if (body[k] !== undefined) existing[k] = cleanInt(body[k]);
          }
          const skip = body.skip_rate ?? body.skipRate;
          if (skip !== undefined) existing.skip_rate = cleanDecimal(skip, 100);
          const watch = body.avg_watch_seconds ?? body.avgWatchSeconds;
          if (watch !== undefined) existing.avg_watch_seconds = cleanDecimal(watch, 3600);
          existing.updated_at = nowIso();
          return rowScript({ ...existing });
        });
        return sendJson(res, 200, { ok: true, script });
      }

      if (p === '/api/metrics' && (req.method === 'POST' || req.method === 'PUT')) {
        const body = await readBody(req);
        const date = isDate(body.date) ? body.date : todayLocal();
        const metrics = await mutate((state) => {
          state.metrics[date] = {
            date,
            cold_leads: cleanInt(body.cold_leads ?? body.coldLeads),
            calls_booked: cleanInt(body.calls_booked ?? body.callsBooked),
            hot_calls: cleanInt(body.hot_calls ?? body.hotCalls),
            sales_3000: cleanInt(body.sales_3000 ?? body.sales3000),
            sales_7000: cleanInt(body.sales_7000 ?? body.sales7000),
            income: cleanNum(body.income),
            site_visits: cleanInt(body.site_visits ?? body.siteVisits),
            site_inquiries: cleanInt(body.site_inquiries ?? body.siteInquiries),
            followers: cleanInt(body.followers),
            note: cleanStr(body.note, 5000),
            updated_at: nowIso(),
          };
          return { ...state.metrics[date] };
        });
        return sendJson(res, 200, { ok: true, metrics });
      }

      if (p === '/api/tasks' && req.method === 'POST') {
        const body = await readBody(req);
        const date = isDate(body.date) ? body.date : todayLocal();
        if (!body.title) throw httpError(400, 'title required');
        const task = await mutate((state) => {
          if (!state.days[date]) {
            state.days[date] = { date, focus: '', summary: '', created_at: nowIso(), updated_at: nowIso() };
          }
          const row = {
            id: state.nextTaskId++, external_id: `manual-${crypto.randomUUID()}`, date,
            owner: OWNERS.includes(body.owner) ? body.owner : 'together',
            title: cleanStr(body.title, 500), details: cleanStr(body.details),
            why: cleanStr(body.why, 2000), time: cleanStr(body.time, 20),
            priority: ['high', 'normal', 'low'].includes(body.priority) ? body.priority : 'normal',
            duration_min: cleanInt(body.durationMin ?? body.duration_min, 1440),
            status: 'open', note: '', sort_order: 999,
            created_at: nowIso(), updated_at: nowIso(),
          };
          state.tasks.push(row);
          return rowTask({ ...row });
        });
        return sendJson(res, 201, { ok: true, task });
      }

      if (p === '/api/scripts' && req.method === 'POST') {
        const body = await readBody(req);
        const date = isDate(body.date) ? body.date : todayLocal();
        if (!body.title) throw httpError(400, 'title required');
        const script = await mutate((state) => {
          if (!state.days[date]) {
            state.days[date] = { date, focus: '', summary: '', created_at: nowIso(), updated_at: nowIso() };
          }
          const row = {
            id: state.nextScriptId++, external_id: `manual-${crypto.randomUUID()}`, date,
            title: cleanStr(body.title, 500), format: cleanStr(body.format || 'educational', 50),
            goal: cleanStr(body.goal, 500), publish_time: cleanStr(body.publishTime || body.publish_time, 20),
            hook: cleanStr(body.hook, 2000), body: cleanStr(body.body), filming: cleanStr(body.filming),
            caption: cleanStr(body.caption, 5000), cta: cleanStr(body.cta, 1000),
            target_duration: cleanStr(body.targetDuration || body.target_duration, 100),
            pinned_comment: cleanStr(body.pinnedComment || body.pinned_comment, 1000),
            status: 'idea', views: 0, likes: 0, comments: 0, saves: 0, shares: 0,
            followers: 0, leads: 0, skip_rate: 0, avg_watch_seconds: 0, note: '', sort_order: 999,
            created_at: nowIso(), updated_at: nowIso(),
          };
          state.scripts.push(row);
          return rowScript({ ...row });
        });
        return sendJson(res, 201, { ok: true, script });
      }

      throw httpError(404, 'unknown endpoint');
    }

    if (req.method !== 'GET') throw httpError(405, 'method not allowed');
    return serveStatic(req, res, p);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    if (!res.headersSent) return sendJson(res, status, { error: err.message || 'server error' });
    return res.end();
  }
}

module.exports = { handler };

// Local / Docker / VPS: run as a long-lived server.
// On Vercel, api/index.js exports the handler instead (no listen()).
if (require.main === module) {
  const server = http.createServer(handler);
  server.listen(PORT, HOST, () => {
    console.log(`Options Academy app listening on http://${HOST}:${PORT} (storage: ${store.kind})`);
  });
}
