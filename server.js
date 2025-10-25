// server.js ＝ PV専用（CityHeaven管理画面）
// ・横持ちテーブル対応（1行目=キャスト名、1列目=日付）
// ・前日参照（?date=YYYY-MM-DD → 前日）
// ・表記揺れ/ノイズに強い名前マッチ（NFKC・記号除去・ノイズ語除去・スコアリング）
// ・aliases.json による手動マッピング（任意）
// ・診断2種 / mock 対応
// 前提: package.json に { "type": "module" }, casts.json あり, auth.json 済み (save-auth.js)

import express from 'express';
import fs from 'fs';
import { chromium } from 'playwright';

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT || 3000);
const ADMIN_URL =
  process.env.ADMIN_URL ||
  'https://newmanager.cityheaven.net/C2TokeiGirl.php?shopdir=st_fairyangel';
const WAIT = (ms) => new Promise((r) => setTimeout(r, ms));

const FRAME_REGEX = process.env.ADMIN_FRAME_REGEX
  ? new RegExp(process.env.ADMIN_FRAME_REGEX)
  : null;
const TABLE_INDEX =
  process.env.ADMIN_TABLE_INDEX !== undefined
    ? Number(process.env.ADMIN_TABLE_INDEX)
    : null;

/* ================= 共通ユーティリティ ================= */

function toNFKC(s) {
  try { return s.normalize('NFKC'); } catch { return s; }
}

// ノイズ語（ヘッダーに混ざりがちな飾り・状態語）
const NOISE_WORDS = [
  '体験入店', '体験', '期間限定', '入店', '新人', '指名', '本指名', '在籍', '本日',
  '出勤予定', '出勤', '休み', 'お休み', '神楽', 'New', 'NEW', 'new'
];

function removeNoiseWords(s) {
  let t = s;
  for (const w of NOISE_WORDS) {
    t = t.replace(new RegExp(w, 'gi'), '');
  }
  return t;
}

// 記号・装飾の除去（日本語を残しつつ、一般的な飾りを削る）
function stripSymbols(s) {
  return s
    .replace(/\s+/g, '')
    .replace(/[☆★♪♫・\-‐–—＿_（）\(\)\[\]【】…｡。•※↑↓→←：:／/|｜〜~!！?？@＠#＃\$￥%^％&＆=＝＋+､,．.・、]/g, '')
    .replace(/\p{Emoji_Presentation}|\p{Extended_Pictographic}/gu, '');
}

function normName(raw = '') {
  const s = toNFKC(String(raw));
  return stripSymbols(removeNoiseWords(s)).toLowerCase();
}

function loadCasts() {
  const cfg = JSON.parse(fs.readFileSync('./casts.json', 'utf-8'));
  return cfg.filter((x) => x.active !== false);
}

function loadAliases() {
  try {
    const obj = JSON.parse(fs.readFileSync('./aliases.json', 'utf-8'));
    // { "もな☆体験入店♪": "もな", ... } を正規化して使う
    const map = new Map();
    for (const [k, v] of Object.entries(obj)) {
      map.set(normName(k), v); // 値（キャスト名）はそのまま（後で casts.json と突合）
    }
    return map;
  } catch {
    return new Map();
  }
}

async function newAuthedContext(browser) {
  if (!fs.existsSync('./auth.json')) {
    throw new Error('auth.json がありません。先に `node save-auth.js` で保存してください。');
  }
  return await browser.newContext({
    storageState: './auth.json',
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
  });
}

// セルから出現する数値の最大値（記号混じり/複数数値対応）
function extractMaxNumber(cell) {
  const txt = String(cell ?? '');
  const matches = txt.match(/\d[\d,]*/g);
  if (!matches) return 0;
  let max = 0;
  for (const m of matches) {
    const n = Number(m.replace(/,/g, ''));
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return max;
}

// ヘッダー名（正規化済）と casts.json（正規名）のマッチングスコア
function matchScore(normHeader, normCast) {
  if (!normHeader || !normCast) return 0;
  if (normHeader === normCast) return 100;           // 完全一致
  if (normHeader.includes(normCast)) return 90;      // header側にcastが含まれる（「もな体験入店」 vs 「もな」）
  if (normCast.includes(normHeader)) return 80;      // cast側にheaderが含まれる
  if (normHeader.startsWith(normCast)) return 70;
  if (normHeader.endsWith(normCast)) return 60;
  return 0;
}

/* ================= 診断エンドポイント ================= */

// 1) 全frameの全table先頭行（ヘッダ）を見る
app.get('/debug/admin-scan', async (_req, res) => {
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await newAuthedContext(browser);
    const page = await ctx.newPage();
    await page.goto(ADMIN_URL, { waitUntil: 'networkidle', timeout: 60000 });

    const out = [];
    for (const frame of page.frames()) {
      const name = frame.name() || '(top)';
      const url = frame.url();
      let tables = [];
      try {
        tables = await frame.$$eval('table', (ts) =>
          ts.map((t, idx) => {
            const tr = t.querySelector('tr');
            const cells = tr
              ? Array.from(tr.querySelectorAll('th,td')).map((td) =>
                  (td.textContent || '').trim()
                )
              : [];
            return { idx, head: cells.join(' | ').slice(0, 220) };
          })
        );
      } catch {
        tables = [];
      }
      out.push({ frame: name, url, tables });
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  } finally {
    await browser.close();
  }
});

// 2) 実際の表行（先頭30行）をダンプ
app.get('/debug/pv-rows', async (_req, res) => {
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await newAuthedContext(browser);
    const page = await ctx.newPage();
    await page.goto(ADMIN_URL, { waitUntil: 'networkidle', timeout: 60000 });

    const frames = page.frames();
    const sorted = FRAME_REGEX
      ? [...frames].sort(
          (a, b) =>
            (FRAME_REGEX.test(a.url()) ? -1 : 0) -
            (FRAME_REGEX.test(b.url()) ? -1 : 0)
        )
      : frames;

    let rowsData = null;
    for (const frame of sorted) {
      const sel =
        TABLE_INDEX !== null && !Number.isNaN(TABLE_INDEX)
          ? `table:nth-of-type(${Number(TABLE_INDEX) + 1}) tr`
          : 'table tr';
      const rows = await frame
        .$$eval(sel, (trs) =>
          trs.slice(0, 80).map((tr) =>
            Array.from(tr.querySelectorAll('th,td')).map((td) =>
              (td.textContent || '').trim()
            )
          )
        )
        .catch(() => []);
      if (rows && rows.length) {
        rowsData = rows;
        break;
      }
    }
    if (!rowsData) return res.status(404).json({ error: 'no rows' });
    res.json(rowsData.slice(0, 30));
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  } finally {
    await browser.close();
  }
});

// 3) ヘッダーとキャストの突合結果を可視化
app.get('/debug/header-map', async (_req, res) => {
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await newAuthedContext(browser);
    const page = await ctx.newPage();
    await page.goto(ADMIN_URL, { waitUntil: 'networkidle', timeout: 60000 });

    // 表抽出（先頭テーブル優先 or 指定idx）
    let rowsData = null;
    const frames = page.frames();
    for (const frame of frames) {
      const rows = await frame
        .$$eval(
          TABLE_INDEX !== null
            ? `table:nth-of-type(${Number(TABLE_INDEX) + 1}) tr`
            : 'table tr',
          (trs) =>
            trs.slice(0, 5).map((tr) =>
              Array.from(tr.querySelectorAll('th,td')).map(
                (td) => (td.textContent || '').trim()
              )
            )
        )
        .catch(() => []);
      if (rows && rows.length) {
        rowsData = rows;
        break;
      }
    }
    if (!rowsData) return res.status(404).json({ error: 'no rows' });

    const headerRow = rowsData[0] || [];
    const cfg = loadCasts();
    const want = cfg.map((x) => x.cast);
    const wantNorm = want.map(normName);
    const aliases = loadAliases();

    const mapping = [];
    for (let c = 1; c < headerRow.length; c++) {
      const raw = headerRow[c] || '';
      const nh = normName(raw);
      let mapped = null;
      // alias 優先
      if (aliases.has(nh)) mapped = aliases.get(nh);

      // スコアマッチ
      if (!mapped) {
        let best = 0,
          bestIdx = -1;
        for (let i = 0; i < wantNorm.length; i++) {
          const s = matchScore(nh, wantNorm[i]);
          if (s > best) {
            best = s;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0 && best >= 60) mapped = want[bestIdx];
      }

      mapping.push({
        col: c,
        headerRaw: raw,
        headerNorm: nh,
        mappedTo: mapped,
      });
    }

    res.json({
      headerRow,
      mapping,
      casts: want,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  } finally {
    await browser.close();
  }
});

/* ================= PV取得（前日） ================= */

async function scrapeAdminPV(browser, targetDay, targetMonth) {
  const ctx = await newAuthedContext(browser);
  const page = await ctx.newPage();
  try {
    await page.goto(ADMIN_URL, { waitUntil: 'networkidle', timeout: 60000 });
    await WAIT(250);

    // frame選定
    const frames = page.frames();
    const sorted = FRAME_REGEX
      ? [...frames].sort(
          (a, b) =>
            (FRAME_REGEX.test(a.url()) ? -1 : 0) -
            (FRAME_REGEX.test(b.url()) ? -1 : 0)
        )
      : frames;

    let rowsData = null;
    for (const frame of sorted) {
      const tables = await frame.$$('table').catch(() => []);
      if (!tables.length) continue;
      const indices =
        TABLE_INDEX !== null && !Number.isNaN(TABLE_INDEX)
          ? [TABLE_INDEX]
          : Array.from({ length: tables.length }, (_, i) => i);

      for (const idx of indices) {
        const rows = await frame
          .$$eval(`table:nth-of-type(${idx + 1}) tr`, (trs) =>
            trs.map((tr) =>
              Array.from(tr.querySelectorAll('th,td')).map(
                (td) => (td.textContent || '').trim()
              )
            )
          )
          .catch(() => []);
        if (rows && rows.length) {
          rowsData = rows;
          break;
        }
      }
      if (rowsData) break;
    }
    if (!rowsData) throw new Error('アクセス表が見つかりません');

    // 横持ち：1行目=ヘッダ、1列目=日付
    const headerRow = rowsData[0] || [];
    const dataRows = rowsData.slice(1);

    // 対象日の行を探す（10/24 / 24 / 24日 に対応）
    let dayRow = null;
    if (targetDay && targetMonth) {
      const mStr = String(targetMonth); // "10" など
      const dStr = String(targetDay);
      const patterns = [
        new RegExp(`^\\s*${mStr}\\s*\\/\\s*${dStr}`), // 10/24...
        new RegExp(`^\\s*${dStr}(?:日)?\\s*$`),       // 24 / 24日
      ];
      for (const r of dataRows) {
        const c0 = String(r[0] || '').replace(/\s+/g, '');
        if (patterns.some((rx) => rx.test(c0))) {
          dayRow = r;
          break;
        }
      }
    }
    // 見つからなければ最後の数値行
    if (!dayRow) {
      for (let i = dataRows.length - 1; i >= 0; i--) {
        const r = dataRows[i] || [];
        if (r.some((cell) => /\d/.test(String(cell || '')))) {
          dayRow = r;
          break;
        }
      }
    }
    if (!dayRow) throw new Error('対象行が見つかりません');

    // casts.json & aliases
    const cfg = loadCasts();
    const want = cfg.map((x) => x.cast);
    const wantNorm = want.map(normName);
    const aliases = loadAliases(); // key: headerNorm, value: castName(原文)

    // ヘッダー列ごとに、どのcastに対応するか決める
    const colToCast = new Map();
    for (let c = 1; c < headerRow.length; c++) {
      const raw = headerRow[c] || '';
      const nh = normName(raw);

      let mappedName = null;

      // 1) alias 優先
      if (aliases.has(nh)) {
        mappedName = aliases.get(nh); // 例: "もな"
      } else {
        // 2) スコアリングでベストを選ぶ
        let best = 0,
          bestIdx = -1;
        for (let i = 0; i < wantNorm.length; i++) {
          const s = matchScore(nh, wantNorm[i]);
          if (s > best) {
            best = s;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0 && best >= 60) mappedName = want[bestIdx];
      }

      if (mappedName) colToCast.set(c, mappedName);
    }

    // PV抽出
    const pvMap = new Map();
    for (let c = 1; c < headerRow.length; c++) {
      const castName = colToCast.get(c);
      if (!castName) continue;
      const pv = extractMaxNumber(dayRow[c]);
      // 重複列があれば最大値を採用
      pvMap.set(castName, Math.max(pvMap.get(castName) || 0, pv));
    }

    // casts.json の順で返却（未検出は 0）
    return want.map((n) => ({ cast: n, pv: pvMap.get(n) ?? 0 }));
  } finally {
    await ctx.close();
  }
}

/* ================= ルート ================= */

app.get('/health', (_req, res) =>
  res.json({
    ok: true,
    routes: ['/health', '/debug/admin-scan', '/debug/pv-rows', '/debug/header-map', '/api/pv-admin'],
  })
);

// /api/pv-admin?date=YYYY-MM-DD[&mock=1] → 前日分を返す（同月前提）
app.get('/api/pv-admin', async (req, res) => {
  const date = req.query.date;
  if (!date) return res.status(400).json({ error: 'date query required (YYYY-MM-DD)' });

  const cfg = loadCasts();

  if (req.query.mock === '1') {
    const data = cfg.map((c, i) => ({ cast: c.cast, pv: 500 + i * 37 }));
    return res.json({ date, data });
  }

  // 前日 day/month を算出（同月前提。月またぎは最後の数値行フォールバック）
  let targetDay = null,
    targetMonth = null;
  try {
    const m = String(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      targetMonth = Number(m[2]); // 1..12
      targetDay = Number(m[3]) - 1;
      if (targetDay < 1) targetDay = null;
    }
  } catch {}

  const browser = await chromium.launch({ headless: true });
  try {
    const data = await scrapeAdminPV(browser, targetDay, targetMonth);
    return res.json({ date, data });
  } catch (e) {
    console.error('[pv-admin] error:', e);
    return res.status(500).json({ error: 'admin scrape failed', message: e.message });
  } finally {
    await browser.close();
  }
});

app.listen(PORT, () => console.log(`Server listening on ${PORT}`));
