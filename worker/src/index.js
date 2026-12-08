/**
 * 错题库评分云端（Cloudflare Worker + KV，全程免费额度内）
 *
 *   POST /rate   {"ratings":{"recXXX":8,"recYYY":0}}  → 写 KV
 *   GET  /stats  → {"count":n,"updated":"ISO"}
 *   GET  /sync   → 立刻把 KV 里的评分写回飞书
 *   cron 每 15 分钟 → 自动写回飞书「质量评分」
 *
 * 为什么要 Worker（2026-12-08 定）：
 *  · GitHub Actions 因账号账单问题全部停摆，而飞书凭证又不能暴露给静态页面；
 *  · Cloudflare Worker 免费额度 10 万次/天，KV 免费 10 万读/1 千写/天，够用；
 *  · 页面在 *.pages.dev、Worker 在 *.workers.dev，不同源 ⇒ body 用 text/plain
 *    发（避免 CORS 预检），回包统一补 Access-Control-Allow-Origin。
 *
 * KV 布局：s0..s31（按 record_id 哈希分片，避免天天读一个大值）+ meta。
 */
const KEY_COUNT = 32;
const TABLE = 'tbljDPBXGNEZnEA1';
const BASE = 'DcJzbLadCaGbGws2ZekchGHhnVe';
const FIELD = '质量评分';

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
  };
}
function json(obj, status, origin) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json;charset=UTF-8' }, cors(origin)),
  });
}
function shard(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return 's' + (h % KEY_COUNT);
}
function originAllowed(origin, env) {
  if (!origin) return true;
  if (origin.startsWith('http://localhost') || origin.startsWith('http://127.0.0.1')) return true;
  const extra = (env.ALLOW_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  return [...extra, 'https://mistake-bank.pages.dev', 'https://kuangketongxue.github.io'].some(
    o => origin === o || origin.startsWith(o.replace(/\/$/, ''))
  );
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (!originAllowed(origin, env)) return json({ ok: false, error: 'origin not allowed' }, 403, origin);
    const H = cors(origin);

    try {
      if (url.pathname === '/rate' && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await req.text()); } catch { return json({ ok: false, error: 'bad json' }, 400, origin); }
        const ratings = (body && body.ratings) || {};
        const byShard = {};
        let n = 0;
        for (const [id, v] of Object.entries(ratings)) {
          if (!/^rec[A-Za-z0-9]{5,}$/.test(id)) continue;
          const num = Math.max(0, Math.min(10, Number(v) | 0));
          (byShard[shard(id)] ||= {})[id] = num;
          n++;
        }
        if (!n) return json({ ok: true, taken: 0 }, 200, origin);

        await Promise.all(Object.entries(byShard).map(async ([k, add]) => {
          const cur = (await env.MB.get(k, 'json')) || {};
          Object.assign(cur, add);
          await env.MB.put(k, JSON.stringify(cur), { expirationTtl: 60 * 60 * 24 * 400 });
        }));
        ctx.waitUntil(env.MB.put('meta', JSON.stringify({ updated: new Date().toISOString(), ver: body.ver || '' })));
        ctx.waitUntil(pushToFeishu(env, ctx).catch(e => console.log('feishu sync:', e.message)));
        return json({ ok: true, taken: n }, 200, origin);
      }

      if (url.pathname === '/stats') {
        let count = 0;
        for (let i = 0; i < KEY_COUNT; i++) {
          const v = await env.MB.get('s' + i, 'json');
          if (v) count += Object.keys(v).length;
        }
        const meta = (await env.MB.get('meta', 'json')) || {};
        return json({ count, updated: meta.updated || '', hasFeishu: !!env.FEISHU_APP_ID }, 200, origin);
      }

      if (url.pathname === '/sync') {
        return json(await pushToFeishu(env, ctx), 200, origin);
      }

      if (url.pathname === '/') {
        return new Response('mistake-bank ratings api\nPOST /rate\nGET /stats\nGET /sync', { headers: H });
      }
      return json({ ok: false, error: 'not found' }, 404, origin);
    } catch (e) {
      return json({ ok: false, error: String(e && e.message || e) }, 500, origin);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(pushToFeishu(env, ctx).catch(e => console.log('scheduled sync:', e.message)));
  },
};

/* ───────── 飞书回写（口径与 scripts/push_ratings.py 完全一致：只写有变化的） ───────── */
async function feishuToken(env) {
  const r = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: env.FEISHU_APP_ID, app_secret: env.FEISHU_APP_SECRET }),
  });
  const d = await r.json();
  if (d.code !== 0) throw new Error('feishu token: ' + d.msg);
  return d.tenant_access_token;
}

async function feishu(token, path, method, body) {
  const r = await fetch('https://open.feishu.cn/open-apis' + path, {
    method: method || 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=utf-8' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

async function kvRates(env) {
  const all = {};
  const parts = await Promise.all(
    Array.from({ length: KEY_COUNT }, (_, i) => env.MB.get('s' + i, 'json'))
  );
  for (const v of parts) if (v) for (const [k, n] of Object.entries(v)) all[k] = n;
  return all;
}

export async function pushToFeishu(env, ctx) {
  const wait = (p) => { if (ctx && ctx.waitUntil) ctx.waitUntil(p); return p; };
  if (!env.FEISHU_APP_ID || !env.FEISHU_APP_SECRET) return { ok: false, error: 'missing FEISHU_APP_ID/SECRET' };
  const rates = await kvRates(env);
  const ids = Object.keys(rates);
  if (!ids.length) return { ok: true, checked: 0, updated: 0 };

  const token = await feishuToken(env);
  /* 这张表开了高级权限，附件类接口都要带 extra.bitablePerm 才通得过 */
  const extra = encodeURIComponent(JSON.stringify({ bitablePerm: { tableId: TABLE, rev: 1 } }));

  const cur = {};
  let page = '';
  do {
    const body = { automatic_fields: false };
    if (page) body.page_token = page;
    const d = await feishu(token,
      `/bitable/v1/apps/${BASE}/tables/${TABLE}/records/search?page_size=500&extra=${extra}`, 'POST', body);
    if (d.code !== 0) return { ok: false, error: d.msg, code: d.code };
    for (const it of ((d.data && d.data.items) || [])) {
      cur[it.record_id] = Number((it.fields || {})[FIELD]) || 0;
    }
    page = d.data && d.data.has_more ? d.data.page_token : '';
  } while (page);

  const jobs = [];
  let missing = 0;
  for (const id of ids) {
    if (!(id in cur)) { missing++; continue; }
    const want = rates[id];
    if (want === cur[id]) continue;
    /* 撤销评分（0）→ 字段置空，而不是写字面的 0 */
    jobs.push({ record_id: id, fields: { [FIELD]: want > 0 ? want : null } });
  }

  let updated = 0;
  for (let i = 0; i < jobs.length; i += 100) {
    const chunk = jobs.slice(i, i + 100);
    const d = await feishu(token,
      `/bitable/v1/apps/${BASE}/tables/${TABLE}/records/batch_update?extra=${extra}`, 'POST', { records: chunk });
    if (d.code === 0) updated += chunk.length;
    else console.log('batch_update fail', d.code, d.msg);
  }
  await wait(env.MB.put('meta', JSON.stringify({ updated: new Date().toISOString(), pushed: updated })));
  return { ok: true, checked: ids.length, updated, missing };
}
