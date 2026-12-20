# מערכת שיפור העסק — אפליקציה פרטית לאורי ולערן

אפליקציית ווב פרטית ומשותפת (PWA) לניהול היומיום של עסק לימוד המסחר באופציות:
משימות יומיות לאורי / ערן / יחד, שני תסריטי סרטונים ביום, מדדי משפך, ובדק בית שבועי.
Muse הוא ה"מוח": הוא מסנכרן תוכנית יומית ב־08:00 ובדק בית שבועי דרך API מאובטח,
וקורא בחזרה מה בוצע ומה היו התוצאות.

**טכנולוגיה:** Node 24, בלי שום תלויות חיצוניות. ממשק עברית RTL מותאם למובייל + API.
אחסון מתחלף (`storage.js`): בפרודקשן ב־Vercel — **Neon Postgres** דרך SQL-over-HTTP
(מוגדר ב־`DATABASE_URL`); מקומית / Docker / VPS — קובץ SQLite. אותו API ואותו ממשק בשני המצבים.

---

## הרצה מקומית

דרוש Node 24 ומעלה. אין צורך ב־`npm install` — אין תלויות.

```bash
cd options-academy-app

# 1. יצירת hash לסיסמה של כל משתמש
PW='הסיסמה-של-אורי' node scripts/hash-password.js
PW='הסיסמה-של-ערן' node scripts/hash-password.js

# 2. יצירת סודות
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # SYNC_API_KEY

# 3. הרצה (החליפו את הערכים)
SESSION_SECRET='...' \
SYNC_API_KEY='...' \
APP_USERS_JSON='[{"username":"ori","displayName":"אורי","passwordHash":"scrypt$...$..."},{"username":"eran","displayName":"ערן","passwordHash":"scrypt$...$..."}]' \
SEED_DEMO=true \
node server.js
```

פתחו `http://localhost:3000`. עם `SEED_DEMO=true` ומסד נתונים ריק תיכנס תוכנית הדוגמה של 2026-12-21.
המסד נשמר ב־`./data/app.db` (או בנתיב שב־`DATABASE_PATH`).

**הוספה למסך הבית:** באייפון — Safari ← שיתוף ← "הוסף למסך הבית".
באנדרואיד — Chrome ← תפריט ⋮ ← "התקן אפליקציה" / "הוסף למסך הבית".

## משתני סביבה

| משתנה | תיאור |
|---|---|
| `PORT` | פורט האזנה (ברירת מחדל 3000; רוב המארחים מזריקים אוטומטית) |
| `NODE_ENV` | `production` בפריסה חיה (מפעיל Secure cookie ו־HSTS) |
| `DATABASE_URL` | חיבור Neon Postgres בפרודקשן (נוצר אוטומטית מהאינטגרציה ב־Vercel; גם `POSTGRES_URL` מתקבל) |
| `DATABASE_PATH` | רק מקומית/VPS: נתיב קובץ ה־SQLite (למשל `/data/app.db`); מתעלמים ממנו כשיש `DATABASE_URL` |
| `SESSION_SECRET` | מחרוזת אקראית ארוכה לחתימת עוגיות כניסה |
| `SYNC_API_KEY` | מפתח Bearer של Muse ל־`/api/sync/*` |
| `APP_USERS_JSON` | מערך JSON של שני המשתמשים: `username`, `displayName`, `passwordHash` בפורמט `scrypt$...` |
| `SEED_DEMO` | `true` כדי להכניס את יום הדוגמה בהפעלה ראשונה על DB ריק |

ראו `.env.example`. **לעולם לא לשמור סודות אמיתיים בקוד או ב־git.**

## אבטחה

- כניסה לשני משתמשים בלבד, סיסמאות ב־scrypt, הגבלת ניסיונות כניסה (10 ב־15 דקות ל־IP).
- עוגיית session חתומה ב־HMAC, `HttpOnly`, `SameSite=Lax`, `Secure` ב־HTTPS/production, תפוגה 14 יום.
- בדיקת Origin על כתיבות מהדפדפן (CSRF), כותרות אבטחה ו־CSP.
- ה־API של Muse מוגן ב־Bearer key בהשוואה בזמן קבוע.
- ה־service worker שומר במטמון רק את שלד האפליקציה, לעולם לא תשובות API.

## פריסה חיה חינמית: Render Free + Neon Free (הדרך המומלצת)

אורי לא רוצה לשלם, ולכן זו הדרך: **Render Free** מריץ את שרת ה־Node,
ו־**Neon Free** שומר את הנתונים ב־Postgres חיצוני. שני החשבונות חינמיים.
בתיקייה יש `render.yaml` מוכן (Blueprint) עם `plan: free`.

**מגבלת Render Free:** השירות נרדם אחרי כ־15 דקות בלי פעילות, והבקשה
הראשונה מעירה אותו תוך כדקה. **אין אובדן נתונים** בשינה או בהפעלה מחדש,
כי כל הנתונים ב־Neon ולא בדיסק של Render. אם `DATABASE_URL` חסר ב־Render,
האפליקציה מחזירה 503 בכוונה במקום לשמור על דיסק זמני ולאבד נתונים.

1. **יצירת מסד נתונים חינמי ב־Neon:** הירשמו ב־neon.tech ← New Project,
   תוכנית **Free**, אזור קרוב (למשל Frankfurt). בעמוד הפרויקט ← Connect,
   העתיקו את מחרוזת החיבור (`postgresql://...`). אין צורך ליצור טבלאות;
   האפליקציה יוצרת את טבלת `app_state` בעצמה בהפעלה הראשונה.
2. **יצירת שירות ב־Render:** הירשמו ב־render.com ← New ← **Blueprint**
   וחברו את הריפו שמכיל את התיקייה הזו (ה־`render.yaml` ייצור Web Service
   חינמי עם Start Command ‏`npm start` ו־Health Check ב־`/healthz`).
   חלופה ידנית: New ← Web Service ← חברו ריפו, Runtime: **Node**,
   Instance Type: **Free**, Build Command: `true` (אין תלויות),
   Start Command: `npm start`, Health Check Path: `/healthz`.
   שימו לב: Render לא תומך בהעלאת קבצים ישירה — הקוד חייב להגיע מריפו
   Git (GitHub/GitLab/Bitbucket) או מ־Docker image.
3. **משתני סביבה** (בשירות ← Environment; ב־Blueprint הם כבר מוצהרים
   ורק צריך למלא ערכים):
   - `DATABASE_URL` — מחרוזת החיבור מ־Neon (שלב 1).
   - `SESSION_SECRET` — מחרוזת אקראית ארוכה.
   - `SYNC_API_KEY` — מפתח ה־Bearer של Muse.
   - `APP_USERS_JSON` — שני המשתמשים עם `passwordHash` מ־`scripts/hash-password.js`.
   - `SEED_DEMO=true` — רק לפריסה הראשונה על DB ריק, כדי שתיכנס תוכנית
     מחר; אחרי שהיא נכנסה אפשר להסיר או להשאיר (ה־seed רץ רק על DB ריק).
   - `NODE_ENV=production` ו־`NODE_VERSION=24` כבר ב־`render.yaml`.
     את `PORT` Render מזריק אוטומטית והאפליקציה מאזינה לו — לא מגדירים ידנית.
4. **Deploy** (או Manual Deploy ← Deploy latest commit אחרי שינוי משתנים).
5. **בדיקה:** פתחו `https://<השירות>.onrender.com/healthz` — אמור להחזיר
   `{"ok":true,"storage":"postgres",...}`. הפתיחה הראשונה אחרי שינה יכולה
   לקחת כדקה. אם חוזר 503 עם הודעה על `DATABASE_URL`, המשתנה חסר או שגוי.
6. **דומיין מותאם (אופציונלי):** בשירות ← Settings ← Custom Domains ←
   הוסיפו `app.options-academy.com`, ואצל ספק ה־DNS הוסיפו את רשומת
   ה־CNAME ש־Render מציג. ה־SSL אוטומטי וחינמי.

## פריסה חלופית ב־Vercel + Neon

Vercel הוא serverless — אין דיסק קבוע, לכן הנתונים נשמרים ב־Neon Postgres חיצוני.
האפליקציה כבר מוכנה: `api/index.js` הוא נקודת הכניסה, `vercel.json` מנתב `/api/*`
ו־`/healthz` לפונקציה, וקבצי `public/` מוגשים מה־CDN. אין צורך ב־build ואין תלויות להתקין.

1. **יצירת פרויקט ב־Vercel:** Add New ← Project, חברו את הריפו (או העלו את התיקייה עם
   `vercel deploy`). Framework Preset: **Other**. Build Command ו־Output Directory: להשאיר ריק.
   Root Directory: תיקיית האפליקציה הזו.
2. **יצירת מסד נתונים (חובה לפני שהאפליקציה תעבוד):** בפרויקט ← **Storage** ←
   Create Database / Marketplace ← **Neon** (Postgres), תוכנית **Free**, אזור קרוב
   (למשל Frankfurt). חברו אותו לפרויקט — Vercel יזריק אוטומטית `DATABASE_URL`
   (ו־`DATABASE_URL_UNPOOLED`) למשתני הסביבה. אין צורך ליצור טבלאות ידנית;
   האפליקציה יוצרת את טבלת `app_state` בעצמה בהפעלה הראשונה.
   שימו לב: "Vercel Postgres" הישן כבר לא קיים — Neon מה־Marketplace הוא המחליף.
3. **משתני סביבה נוספים** (Settings ← Environment Variables, ל־Production):
   - `SESSION_SECRET` — מחרוזת אקראית ארוכה.
   - `SYNC_API_KEY` — מפתח ה־Bearer של Muse.
   - `APP_USERS_JSON` — שני המשתמשים עם `passwordHash` מ־`scripts/hash-password.js`.
   - `SEED_DEMO=true` — רק לפריסה הראשונה אם רוצים את יום הדוגמה; אחר כך אפשר להסיר.
   - לא צריך `PORT`, `DATABASE_PATH` או `NODE_ENV` ב־Vercel.
4. **Deploy** (או Redeploy אם הפרויקט נוצר לפני הוספת ה־DB/המשתנים — משתנים חדשים
   נכנסים לתוקף רק בפריסה חדשה).
5. **בדיקה:** פתחו `https://<הפרויקט>.vercel.app/healthz` — אמור להחזיר
   `{"ok":true,"storage":"postgres",...}`. אם חוזר 503 עם הודעה על `DATABASE_URL`,
   ה־Neon לא מחובר לפרויקט או שלא נעשה Redeploy אחרי החיבור.
6. **דומיין מותאם:** Settings ← Domains ← הוסיפו `app.options-academy.com`,
   ואצל ספק ה־DNS הוסיפו את רשומת ה־CNAME ש־Vercel מציג. ה־SSL אוטומטי.

הערות: תוכנית Neon Free מספיקה בהרבה לשני משתמשים. אם `DATABASE_URL` חסר ב־Vercel,
האפליקציה מחזירה 503 בכוונה במקום לשמור על דיסק זמני ולאבד נתונים.
כתיבות במקביל מוגנות בנעילת גרסה (optimistic locking) עם ניסיון חוזר אוטומטי.

## פריסה חלופית עם שרת קבוע (SQLite)

אם מעדיפים שרת רגיל במקום Vercel: **חייבים volume קבוע** לקובץ ה־SQLite,
אחרת הנתונים נמחקים בכל פריסה מחדש. לא מגדירים `DATABASE_URL` במצב הזה.

### Render עם SQLite (לא מומלץ)
ב־Render Free אין דיסק קבוע, ולכן SQLite שם יאבד נתונים. הדרך החינמית
הנכונה היא Render Free + Neon כמתואר למעלה. SQLite ב־Render דורש תוכנית
בתשלום עם Disk (mount path `/data`, `DATABASE_PATH=/data/app.db`).

### Railway
1. New Project ← Deploy from repo / Dockerfile.
2. הוסיפו Volume עם mount path `/data`, הגדירו `DATABASE_PATH=/data/app.db`.
3. הגדירו משתני סביבה, וייצרו דומיין ב־Settings ← Networking.

### Fly.io
```bash
fly launch --no-deploy
fly volumes create data --size 1
# ב-fly.toml: [[mounts]] source="data" destination="/data"
fly secrets set SESSION_SECRET=... SYNC_API_KEY=... APP_USERS_JSON='[...]'
fly deploy
```
הגדירו גם `DATABASE_PATH=/data/app.db` ו־`NODE_ENV=production` ב־`[env]` של `fly.toml`.

### VPS (עם Docker)
```bash
docker build -t options-academy-app .
docker run -d --name options-academy --restart unless-stopped \
  -p 3000:3000 -v options-academy-data:/data \
  -e NODE_ENV=production -e DATABASE_PATH=/data/app.db \
  -e SESSION_SECRET='...' -e SYNC_API_KEY='...' \
  -e APP_USERS_JSON='[...]' \
  options-academy-app
```
לפניו שימו reverse proxy עם HTTPS (Caddy הכי פשוט, או nginx + Let's Encrypt).

### חיבור תת־הדומיין `app.options-academy.com`
1. אצל ספק ה־DNS של options-academy.com הוסיפו רשומת `CNAME` בשם `app`
   שמצביעה לכתובת שהמארח נתן (ב־Vercel: הערך שמוצג ב־Settings ← Domains;
   ב־Render/Railway/Fly: `xxxx.onrender.com` / `xxxx.up.railway.app` / `xxxx.fly.dev`),
   או רשומת `A` ל־IP של ה־VPS.
2. במארח הוסיפו את הדומיין המותאם `app.options-academy.com` וחכו לאישור ה־SSL.
3. שלחו לערן את הקישור, שם המשתמש והסיסמה שלו (בערוץ פרטי), והנחו אותו להוסיף למסך הבית.

## גיבוי מסד הנתונים

ב־Vercel/Neon: הנתונים בשורה אחת בטבלת `app_state`. גיבוי = ייצוא מה־Neon Console
(SQL Editor: `SELECT data FROM app_state WHERE id = 1;` ושמירת ה־JSON), או שימוש
ב־branch/שחזור נקודתי של Neon לפי התוכנית. מומלץ ייצוא שבועי.

מקומית/VPS: הכול בקובץ SQLite אחד. גיבוי בטוח בזמן ריצה:

```bash
sqlite3 /data/app.db ".backup /data/backup-$(date +%F).db"
```

או פשוט להעתיק את הקובץ כשהשרת כבוי. מומלץ גיבוי שבועי אוטומטי (cron) והורדת עותק למקום נוסף.
שחזור = החלפת `app.db` בעותק הגיבוי והפעלה מחדש.

## API

### דפדפן (עוגיית session)
- `POST /api/login` · `POST /api/logout` · `GET /api/me`
- `GET /api/state?date=YYYY-MM-DD` — יום, משימות, תסריטים, מדדים, סיכום שבוע, בדק בית אחרון
- `PATCH /api/tasks/:id` — `{status: open|done|skipped, note}`
- `PATCH /api/scripts/:id` — `{status: idea|filmed|published, views, likes, comments, saves, shares, followers, leads, note}`
- `PUT /api/metrics` — מדדי יום
- `POST /api/tasks` · `POST /api/scripts` — הוספה ידנית

### סנכרון Muse (Bearer `SYNC_API_KEY`)
- `GET /api/sync/state?from=YYYY-MM-DD&to=YYYY-MM-DD` — קריאת ביצוע ומדדים לטווח
- `POST /api/sync/day` — upsert של יום + משימות + תסריטים.
  לפי `externalId` קבוע לכל פריט; סנכרון חוזר **לא דורס** סטטוס/הערות/ביצועים שכבר סומנו.
- `POST /api/sync/review` — upsert של בדק בית שבועי לפי `externalId`
- `GET /healthz` — בדיקת חיים (בלי אימות)

דוגמאות:

```bash
export APP=https://app.options-academy.com
export KEY='ה-SYNC_API_KEY'

curl -s "$APP/healthz"

# קריאת מצב השבוע
curl -s -H "Authorization: Bearer $KEY" \
  "$APP/api/sync/state?from=2026-12-20&to=2026-12-26"

# שליחת תוכנית יומית (שני סרטונים + משימות)
curl -s -X POST -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  "$APP/api/sync/day" -d '{
  "date": "2026-12-22",
  "focus": "מוקד היום במשפט אחד",
  "summary": "הערות קצרות",
  "tasks": [
    {"externalId":"d2-eran-website","owner":"eran","time":"16:00","durationMin":60,
     "priority":"high","title":"משימת אתר יומית","details":"...","why":"..."}
  ],
  "scripts": [
    {"externalId":"d2-script-1","title":"כותרת הסרטון","format":"broll",
     "goal":"צפיות + עוקבים","publishTime":"12:30","targetDuration":"7–15 שניות",
     "hook":"...","body":"...","filming":"...","caption":"...","cta":"...",
     "pinnedComment":"שאלת ויכוח לתגובה נעוצה"},
    {"externalId":"d2-script-2","title":"כותרת הסרטון השני","format":"provocative",
     "goal":"צפיות + עוקבים + ויכוח","publishTime":"19:30","targetDuration":"15–25 שניות",
     "hook":"...","body":"...","filming":"...","caption":"...","cta":"...",
     "pinnedComment":"..."}
  ]
}'

# שליחת בדק בית שבועי
curl -s -X POST -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  "$APP/api/sync/review" -d '{
  "externalId": "review-2026-12-20",
  "weekStart": "2026-12-20",
  "title": "מה עבד, מה לא, ומה משתנה",
  "body": "טקסט הבדק המלא..."
}'
```

משימה ראשונה: צפיות ועוקבים, לפי ניתוח Insights של 96 רילס (חציון 1,439 צפיות,
Skip חציון 76.8%). Skip מתחת ל־65% = חציון 2,823 צפיות ו־1.39 עוקבים ל־1K;
Skip מעל 80% = 960 ו־0.19 ל־1K. הדגמת מסך/שרשרת היא מנוע העוקבים (2.36 ל־1K),
מם/טקסט מביא צפיות אבל 0.23 ל־1K, ומיינדסט/אנימציה נכשלים.
יחס שבועי 14: `screen` מסך/אסטרטגיה (5, ‏25–40 שניות), `provocative` דירוג עם מספר
(3, ‏15–25 שניות), `broll` מם עם גשר לסדרה (2, ‏7–15 שניות), `interview` ראיון קצר
(2, ‏20–35 שניות), `carousel` רשימה שבועית לשמירות (1), `rotation`
סלפי/חוץ/חדשות/הוכחה (1, ‏15–30 שניות). שמות ישנים (`educational`, `selfie`,
`news`/`proof` ועוד) עדיין מתקבלים וממופים ליחס החדש. צהריים לחשיפה, ערב למסך/עוקבים.
כיתוב מסתיים בשאלה, ובכל תסריט `targetDuration` ו־`pinnedComment`.
ביצועי סרטון (PATCH `/api/scripts/:id`): `skip_rate`/`skipRate` (אחוז),
`avg_watch_seconds`/`avgWatchSeconds`, `views`, `followers`, `shares`, `saves`,
`likes`, `comments`, `leads`. עוקבים/שמירות/שיתופים ל־1K מחושבים אוטומטית.
יעדי שער לכל סרטון: Skip <65%, זמן צפייה ממוצע ≥8 שניות, שמירות ≥3.5 ל־1K,
עוקבים ≥1.4 ל־1K — מוחזרים כ־`performanceTargets` וכ־`gates` לכל סרטון.
בעלי משימה (`owner`): `ori`, `eran`, `together`.

## מבנה הפרויקט

```
server.js                  API + seed + handler (מקומית גם שרת HTTP)
storage.js                 אחסון: Neon Postgres בפרודקשן, SQLite מקומית
api/index.js               נקודת כניסה serverless ל־Vercel
vercel.json                ניתוב /api/* ו־/healthz לפונקציה + כותרות אבטחה
public/index.html          ממשק (RTL עברית)
public/app.js              לוגיקת ממשק
public/styles.css          עיצוב mobile-first
public/manifest.webmanifest, public/sw.js, public/icon.svg   PWA
scripts/hash-password.js   יצירת hash לסיסמה
scripts/smoke-test.js      בדיקת API מלאה על SQLite ועל Neon מדומה (`npm test`)
Dockerfile, .env.example   פריסה
data/app.db                נוצר בהפעלה (לא ב-git)
```
