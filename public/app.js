'use strict';

const $ = (sel) => document.querySelector(sel);
const OWNER_LABEL = { ori: 'אורי', eran: 'ערן', together: 'יחד' };
const FORMAT_LABEL = {
  screen: 'מסך / אסטרטגיה (25–40 שנ׳)', provocative: 'פרובוקטיבי / דירוג עם מספר (15–25 שנ׳)',
  broll: 'B-roll / מם עם גשר (7–15 שנ׳)', interview: 'ראיון קצר (20–35 שנ׳)',
  carousel: 'קרוסלת רשימה שבועית (שמירות)',
  rotation: 'סלפי / חוץ / חדשות / הוכחה (15–30 שנ׳)',
  educational: 'מסך / אסטרטגיה (25–40 שנ׳)', selfie: 'סלפי / חוץ / חדשות / הוכחה (15–30 שנ׳)',
  news_proof: 'סלפי / חוץ / חדשות / הוכחה (15–30 שנ׳)',
  news: 'סלפי / חוץ / חדשות / הוכחה (15–30 שנ׳)', proof: 'סלפי / חוץ / חדשות / הוכחה (15–30 שנ׳)',
};
const GATE_TARGETS = { skipRateMax: 65, avgWatchSecondsMin: 8, savesPer1000Min: 3.5, followsPer1000Min: 1.4 };
const SCRIPT_STATUS = { idea: 'רעיון', filmed: 'צולם', published: 'פורסם' };

let state = null;
let currentDate = todayStr();
let ownerFilter = 'all';

function todayStr() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
function fmtDate(dateStr) {
  const d = new Date(`${dateStr}T12:00:00`);
  return new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}
function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `שגיאה ${res.status}`);
  return data;
}

// ---------- auth ----------
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const { user } = await api('/api/me');
  if (user) {
    $('#login-view').hidden = true;
    $('#app-view').hidden = false;
    $('#user-label').textContent = user.displayName;
    $('#date-picker').value = currentDate;
    await loadState();
  } else {
    $('#login-view').hidden = false;
    $('#app-view').hidden = true;
  }
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({
        username: $('#login-username').value.trim(),
        password: $('#login-password').value,
      }),
    });
    await boot();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

$('#logout-btn').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST', body: '{}' }).catch(() => {});
  location.reload();
});

// ---------- date nav ----------
$('#date-picker').addEventListener('change', (e) => { currentDate = e.target.value || todayStr(); loadState(); });
$('#prev-day').addEventListener('click', () => { currentDate = addDays(currentDate, -1); $('#date-picker').value = currentDate; loadState(); });
$('#next-day').addEventListener('click', () => { currentDate = addDays(currentDate, 1); $('#date-picker').value = currentDate; loadState(); });
$('#today-btn').addEventListener('click', () => { currentDate = todayStr(); $('#date-picker').value = currentDate; loadState(); });

// ---------- tabs ----------
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.id !== `tab-${btn.dataset.tab}`; });
  });
});

// ---------- state ----------
async function loadState() {
  try {
    state = await api(`/api/state?date=${encodeURIComponent(currentDate)}`);
  } catch (err) {
    if (String(err.message).includes('not logged in')) { location.reload(); return; }
    toast(err.message);
    return;
  }
  renderAll();
}

function renderAll() {
  $('#today-label').textContent = fmtDate(currentDate);
  const focusBox = $('#focus-box');
  if (state.day && (state.day.focus || state.day.summary)) {
    focusBox.hidden = false;
    $('#focus-text').textContent = state.day.focus || '';
    $('#summary-text').textContent = state.day.summary || '';
  } else {
    focusBox.hidden = true;
  }
  renderDayBanner();
  renderTasks();
  renderScripts();
  renderMetrics();
  renderWeek();
}


async function renderDayBanner(){
  const box = $('#day-banner'); if(!box) return; box.innerHTML='';
  const hasPlan = (state.tasks&&state.tasks.length)||(state.scripts&&state.scripts.length);
  if (hasPlan) return;
  const tomorrow = addDays(currentDate,1);
  try{
    const t = await api(`/api/state?date=${tomorrow}`);
    if ((t.tasks&&t.tasks.length)||(t.scripts&&t.scripts.length)){
      box.innerHTML = `<div class="day-banner">📅 אין תוכנית ליום הזה, אבל יש תוכנית למחר (${fmtDate(tomorrow)}).<br>
        <button type="button" class="btn primary" id="goto-tomorrow">מעבר לתוכנית של מחר ←</button></div>`;
      $('#goto-tomorrow').addEventListener('click',()=>{ currentDate=tomorrow; $('#date-picker').value=tomorrow; loadState(); });
    }
  }catch(e){}
}

function emptyBox(text) { return `<div class="empty">${esc(text)}</div>`; }

// ---------- tasks ----------
const CHAPTERS = [
  { key:'content', icon:'🎬', title:'תוכן וצילום', words:['סרטון','צילום','תסריט','עריכה','פרסום','ריל','קרוסלה','הוק','כיתוב','אינסטגרם','B-roll','ראיון'] },
  { key:'sales', icon:'📞', title:'מכירות ולידים', words:['ליד','שיח','מכיר','לקוח','פייפליין','מדריך','וואטסאפ'] },
  { key:'site', icon:'🌐', title:'אתר ושיווק', words:['אתר','ביו','קישור','נעוצ','שיווק','options-academy'] },
  { key:'learn', icon:'📚', title:'לימוד וחומר', words:['חומר','מצגת','קורס','לימוד','מפגש','תלמיד'] },
  { key:'manage', icon:'🎯', title:'ניהול ומדידה', words:['יעד','מדד','בדק','סיכום','תכנון','מעקב'] },
];
function chapterOf(t){
  const hay = `${t.title||''} ${t.details||''}`;
  for (const c of CHAPTERS) if (c.words.some(w=>hay.includes(w))) return c;
  return { key:'other', icon:'📌', title:'כללי' };
}
const CHECK_SVG = '<svg viewBox="0 0 24 24"><path d="M4 12.5 L9.5 18 L20 6"/></svg>';
function taskCard(t){
  return `<article class="task ${esc(t.status)}" data-id="${t.id}">
    <div class="task-main">
      <button type="button" class="check" data-toggle aria-label="סימון בוצע / לא בוצע" title="לחצו לסימון">${CHECK_SVG}</button>
      <div class="task-body">
        <div class="task-title">${esc(t.title)}</div>
        <div class="meta">
          ${t.time?`<span class="tag">🕐 ${esc(t.time)}</span>`:''}
          ${t.duration_min?`<span class="tag">${t.duration_min} דק׳</span>`:''}
          ${t.priority==='high'?'<span class="tag high">⭐ עדיפות גבוהה</span>':''}
          ${t.status==='done'?'<span class="tag gate-pass">בוצע ✓</span>':''}
          ${t.status==='skipped'?'<span class="tag high">דולג</span>':''}
        </div>
        ${t.details?`<div class="details">${esc(t.details)}</div>`:''}
        ${t.why?`<div class="why">${esc(t.why)}</div>`:''}
        <div class="task-actions">
          ${t.status!=='skipped'?'<button type="button" class="mini-btn" data-status="skipped">דלג</button>':'<button type="button" class="mini-btn active-open" data-status="open">החזר לפתוח</button>'}
          <button type="button" class="mini-btn" data-note-toggle>✏️ הערה</button>
        </div>
        <div class="note-row" ${t.note?'':'hidden'}>
          <textarea rows="2" placeholder="מה קרה בפועל? הערת ביצוע…" data-note>${esc(t.note)}</textarea>
          <button type="button" class="btn" data-save-note style="margin-top:.5rem">שמירת הערה</button>
        </div>
      </div>
    </div>
  </article>`;
}
function ownerColumn(owner, icon, tasks){
  const done = tasks.filter(t=>t.status==='done').length;
  const groups = new Map();
  for (const t of tasks){ const c=chapterOf(t); if(!groups.has(c.key)) groups.set(c.key,{c,tasks:[]}); groups.get(c.key).tasks.push(t); }
  const order=[...CHAPTERS.map(c=>c.key),'other'];
  const chapters = order.filter(k=>groups.has(k)).map(k=>{
    const g=groups.get(k);
    return `<div class="chapter"><div class="chapter-title">${g.c.icon} ${g.c.title}</div>${g.tasks.map(taskCard).join('')}</div>`;
  }).join('');
  return `<section class="owner-col">
    <div class="owner-head ${owner}"><span class="avatar">${icon}</span>${OWNER_LABEL[owner]}
      <span class="count">${done}/${tasks.length} בוצעו</span></div>
    ${tasks.length?chapters:'<div class="empty">אין משימות כאן היום 🎉</div>'}
  </section>`;
}
function renderTasks() {
  const list = $('#tasks-list');
  const tasks = state.tasks || [];
  if (!tasks.length) {
    list.innerHTML = emptyBox('אין עדיין תוכנית ליום הזה. התוכנית היומית של Muse תופיע כאן אחרי הסנכרון של 08:00, או הוסיפו משימה ידנית למטה.');
    return;
  }
  const together = tasks.filter(t=>t.owner==='together');
  list.innerHTML = `
    ${together.length?ownerColumn('together','🤝',together):''}
    <div class="columns">
      ${ownerColumn('ori','👨‍🏫',tasks.filter(t=>t.owner==='ori'))}
      ${ownerColumn('eran','🎥',tasks.filter(t=>t.owner==='eran'))}
    </div>`;
  list.querySelectorAll('.task').forEach((card) => {
    const id = card.dataset.id;
    const setStatus = async (status) => {
      try {
        await api(`/api/tasks/${id}`, { method:'PATCH', body: JSON.stringify({ status }) });
        const task = state.tasks.find(t=>String(t.id)===String(id));
        if (task) task.status = status;
        renderTasks();
        toast(status==='done' ? 'כל הכבוד! סומן כבוצע 🎉' : 'עודכן');
      } catch(err){ toast(err.message); }
    };
    card.querySelector('[data-toggle]').addEventListener('click', () => {
      const task = state.tasks.find(t=>String(t.id)===String(id));
      setStatus(task && task.status==='done' ? 'open' : 'done');
    });
    card.querySelectorAll('[data-status]').forEach(btn =>
      btn.addEventListener('click', () => setStatus(btn.dataset.status)));
    card.querySelector('[data-note-toggle]').addEventListener('click', () => {
      const row = card.querySelector('.note-row'); row.hidden = !row.hidden;
      if (!row.hidden) row.querySelector('textarea').focus();
    });
    card.querySelector('[data-save-note]').addEventListener('click', async () => {
      const note = card.querySelector('[data-note]').value;
      try {
        await api(`/api/tasks/${id}`, { method:'PATCH', body: JSON.stringify({ note }) });
        const task = state.tasks.find(t=>String(t.id)===String(id));
        if (task) task.note = note;
        toast('ההערה נשמרה ✓');
      } catch(err){ toast(err.message); }
    });
  });
}

$('#add-task-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        date: currentDate, title: fd.get('title'), owner: fd.get('owner'),
        time: fd.get('time'), details: fd.get('details'),
      }),
    });
    e.target.reset();
    toast('המשימה נוספה ✓');
    await loadState();
  } catch (err) { toast(err.message); }
});

// ---------- scripts ----------
function renderScripts() {
  const list = $('#scripts-list');
  const scripts = state.scripts || [];
  if (!scripts.length) {
    list.innerHTML = emptyBox('אין תסריטים ליום הזה עדיין. שני הסרטונים היומיים יופיעו כאן אחרי הסנכרון של Muse.');
    return;
  }
  const section = (icon, title, body, open) => body ? `
      <details class="script-section" ${open?'open':''}><summary>${icon} ${title}</summary>
      <div class="script-body">${esc(body)}</div></details>` : '';
  list.innerHTML = scripts.map((s, idx) => `
    <article class="script-card" data-id="${s.id}">
      <div class="script-top">
        <div class="meta">
          <span class="tag">${idx===0?'☀️':'🌙'} סרטון ${idx + 1}${s.publish_time?` · ${esc(s.publish_time)}`:''}</span>
          <span class="tag">${esc(FORMAT_LABEL[s.format] || s.format)}</span>
          ${s.target_duration ? `<span class="tag high">⏱️ ${esc(s.target_duration)}</span>` : ''}
          <span class="tag">${esc(SCRIPT_STATUS[s.status]||s.status)}</span>
        </div>
        <h2>${esc(s.title)}</h2>
        ${s.goal?`<div style="opacity:.9;font-size:.9rem">🎯 ${esc(s.goal)}</div>`:''}
      </div>
      ${s.hook ? `<div class="hook">🪝 ${esc(s.hook)}</div>` : ''}
      <div class="script-inner">
      ${section('📝','התסריט',s.body,true)}
      ${section('🎥','הנחיות צילום ועריכה',s.filming,false)}
      ${section('✍️','כיתוב לפוסט',s.caption,false)}
      ${section('📣','קריאה לפעולה',s.cta,false)}
      ${section('📌','תגובה נעוצה',s.pinned_comment,false)}
      <div class="status-row">
        ${Object.entries(SCRIPT_STATUS).map(([key, label]) =>
          `<button type="button" class="status-btn ${s.status === key ? 'active' : ''}" data-status="${key}">${label}</button>`).join('')}
      </div>
      <details class="script-section">
        <summary>📊 ביצועים ${s.views?`· ${Number(s.views).toLocaleString('he-IL')} צפיות`:''}</summary>
        <div class="stat-grid">
          <div class="stat"><div class="num">${s.skip_rate ? `${s.skip_rate}%` : '—'}</div><div class="lbl">Skip (יעד &lt;65%)</div></div>
          <div class="stat"><div class="num">${s.avg_watch_seconds ? `${s.avg_watch_seconds} שנ׳` : '—'}</div><div class="lbl">זמן צפייה (יעד ≥8)</div></div>
          <div class="stat"><div class="num">${s.followersPer1000Views ?? 0}</div><div class="lbl">עוקבים ל־1K (יעד ≥1.4)</div></div>
        </div>
        ${s.gates && s.gates.measured ? `<div class="meta"><span class="tag ${s.gates.passed === s.gates.measured ? 'gate-pass' : 'high'}">יעדי שער: ${s.gates.passed}/${s.gates.measured} עברו</span></div>` : ''}
        <div class="perf-grid">
          ${[['skip_rate', 'Skip %', '0.1'], ['avg_watch_seconds', 'זמן צפייה ממוצע (שנ׳)', '0.1'],
             ['views', 'צפיות'], ['followers', 'עוקבים חדשים'], ['shares', 'שיתופים'],
             ['saves', 'שמירות'], ['likes', 'לייקים'], ['comments', 'תגובות'], ['leads', 'לידים']]
            .map(([k, label, step]) => `<label>${label}<input type="number" min="0" ${step ? `step="${step}"` : ''} inputmode="decimal" data-perf="${k}" value="${s[k] || 0}"></label>`).join('')}
        </div>
        <label style="margin-top:.7rem">הערה
          <textarea rows="2" data-note placeholder="מה עבד / לא עבד בסרטון הזה?">${esc(s.note)}</textarea>
        </label>
        <button type="button" class="btn primary big" data-save-perf>שמירת ביצועים</button>
      </details>
      </div>
    </article>`).join('');

  list.querySelectorAll('.script-card').forEach((card) => {
    const id = card.dataset.id;
    card.querySelectorAll('.status-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/scripts/${id}`, { method: 'PATCH', body: JSON.stringify({ status: btn.dataset.status }) });
          const script = state.scripts.find((s) => String(s.id) === String(id));
          if (script) script.status = btn.dataset.status;
          renderScripts();
          toast('סטטוס הסרטון עודכן ✓');
        } catch (err) { toast(err.message); }
      });
    });
    card.querySelector('[data-save-perf]').addEventListener('click', async () => {
      const payload = { note: card.querySelector('[data-note]').value };
      card.querySelectorAll('[data-perf]').forEach((input) => { payload[input.dataset.perf] = Number(input.value || 0); });
      try {
        await api(`/api/scripts/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast('הביצועים נשמרו ✓');
        await loadState();
      } catch (err) { toast(err.message); }
    });
  });
}

// ---------- metrics ----------
function renderMetrics() {
  const form = $('#metrics-form');
  const m = state.metrics || {};
  const views = (state.scripts || []).reduce((sum, s) => sum + (s.views || 0), 0);
  const scriptFollowers = (state.scripts || []).reduce((sum, s) => sum + (s.followers || 0), 0);
  const followers = m.followers || scriptFollowers;
  const per1000 = views ? Math.round((followers / views) * 1000 * 10) / 10 : 0;
  const kpis = $('#growth-kpis');
  if (kpis) {
    kpis.innerHTML = `
      <div class="stat"><div class="num">${views.toLocaleString('he-IL')}</div><div class="lbl">צפיות היום</div></div>
      <div class="stat"><div class="num">${Number(followers).toLocaleString('he-IL')}</div><div class="lbl">עוקבים חדשים</div></div>
      <div class="stat"><div class="num">${per1000}</div><div class="lbl">עוקבים ל־1,000 צפיות</div></div>`;
  }
  for (const key of ['cold_leads', 'calls_booked', 'hot_calls', 'followers', 'sales_3000',
                     'sales_7000', 'income', 'site_visits', 'site_inquiries']) {
    if (form.elements[key]) form.elements[key].value = m[key] ?? '';
  }
  if (form.elements.note) form.elements.note.value = m.note || '';
  $('#metrics-saved').hidden = true;
}

$('#metrics-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const payload = { date: currentDate, note: fd.get('note') || '' };
  for (const key of ['cold_leads', 'calls_booked', 'hot_calls', 'followers', 'sales_3000',
                     'sales_7000', 'income', 'site_visits', 'site_inquiries']) {
    payload[key] = Number(fd.get(key) || 0);
  }
  try {
    await api('/api/metrics', { method: 'PUT', body: JSON.stringify(payload) });
    $('#metrics-saved').hidden = false;
    toast('המדדים נשמרו ✓');
    await loadState();
    $('#metrics-saved').hidden = false;
  } catch (err) { toast(err.message); }
});

// ---------- week ----------
function renderWeek() {
  const box = $('#week-box');
  const w = state.week;
  if (!w) { box.innerHTML = emptyBox('אין נתוני שבוע עדיין.'); return; }
  const formatRows = Object.entries(w.formats).map(([fmt, v]) => {
    const pct = v.target ? Math.min(100, Math.round((v.published / v.target) * 100)) : 0;
    return `<div class="progress-row">
      <div class="progress-head"><span>${esc(FORMAT_LABEL[fmt] || fmt)}</span>
      <span>${v.published} פורסמו / ${v.target} יעד (${v.planned} מתוכננים)</span></div>
      <div class="bar"><div style="width:${pct}%"></div></div>
    </div>`;
  }).join('');
  const m = w.metrics; const perf = w.performance;
  const weekFollowers = m.followers || perf.followers;
  const weekPer1000 = perf.views ? Math.round((weekFollowers / perf.views) * 1000 * 100) / 100 : 0;
  const stats = [
    ['Skip ממוצע (משוקלל)', perf.avgSkipRate ? `${perf.avgSkipRate}%` : '—'],
    ['זמן צפייה ממוצע', perf.avgWatchSeconds ? `${perf.avgWatchSeconds} שנ׳` : '—'],
    ['צפיות', Number(perf.views).toLocaleString('he-IL')],
    ['עוקבים חדשים', Number(weekFollowers).toLocaleString('he-IL')],
    ['עוקבים ל־1K', weekPer1000],
    ['שמירות ל־1K', perf.savesPer1000Views ?? 0],
    ['יעדי שער שעברו', perf.gatesMeasured ? `${perf.gatesPassed}/${perf.gatesMeasured}` : '—'],
    ['שיתופים', perf.shares], ['תגובות', perf.comments], ['שמירות', perf.saves], ['לייקים', perf.likes || 0],
    ['לידים קרים', m.cold_leads], ['שיחות שנקבעו', m.calls_booked],
    ['שיחות חמות', m.hot_calls], ['מכירות 3,000', m.sales_3000],
    ['מכירות 7,000', m.sales_7000], ['הכנסה ₪', Number(m.income).toLocaleString('he-IL')],
    ['משימות בוצעו', `${w.tasks.done}/${w.tasks.total}`], ['פניות מהאתר', m.site_inquiries],
  ].map(([lbl, num]) => `<div class="stat"><div class="num">${esc(num)}</div><div class="lbl">${esc(lbl)}</div></div>`).join('');

  const ownerRows = Object.entries(w.tasks.byOwner)
    .map(([o, v]) => `<span class="tag owner-${o}">${OWNER_LABEL[o]}: ${v.done}/${v.total}</span>`).join(' ');

  const review = state.latestReview
    ? `<div class="card"><h2>בדק הבית האחרון${state.latestReview.title ? `: ${esc(state.latestReview.title)}` : ''}</h2>
       <div class="review-body">${esc(state.latestReview.body)}</div></div>`
    : `<div class="card"><h2>בדק בית שבועי</h2><p class="muted">עדיין אין בדק בית. הראשון יופיע כאן אחרי הבדק השבועי של Muse ביום חמישי בערב.</p></div>`;

  box.innerHTML = `
    <div class="card">
      <h2>השבוע ${esc(w.from)} עד ${esc(w.to)}</h2>
      <p class="muted">משימה אחת: צפיות ועוקבים. יחס שבועי 14: 5 מסך/אסטרטגיה, 3 פרובוקטיבי דירוג עם מספר, 2 B-roll/מם עם גשר, 2 ראיון קצר, 1 קרוסלת רשימה שבועית, 1 סלפי/חוץ/חדשות/הוכחה. צהריים לחשיפה, ערב למסך. יעדי שער: Skip &lt;65%, זמן צפייה ≥8 שניות, שמירות ≥3.5 ל־1K, עוקבים ≥1.4 ל־1K.</p>
      ${formatRows}
      <div class="meta">${ownerRows}</div>
      <div class="stat-grid">${stats}</div>
    </div>
    ${review}`;
}

boot().catch((err) => toast(err.message));
