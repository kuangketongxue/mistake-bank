/**
 * mistake-bank-api —— 错题库整站 + 评分接口（Cloudflare Worker + Static Assets + KV）
 *
 * 为什么一个 Worker 干全部（2026-12-09 定，被三条死路逼出来的）：
 *   ① *.workers.dev 在本机被 DNS 污染（解析到 31.13.90.19），独立 Worker 地址不可达；
 *   ② Pages Direct Upload 不执行 _worker.js / 不编译 functions（实测 /any-path 也返回 index.html）；
 *   ③ 账号无托管 zone，无法给 Worker 绑自定义域名。
 *   ⇒ 让 Worker 用 assets 绑定自带静态站，页面与接口同源，走 Pages 以外的可达域名即可。
 *
 * 路由：/api/rate（POST 写评分 / GET 查统计）、/api/sync（手动回写飞书）；其余交 env.ASSETS。
 */
const KEY_COUNT = 32;
const TABLE = 'tbljDPBXGNEZnEA1';
const BASE = 'DcJzbLadCaGbGws2ZekchGHhnVe';
const FIELD = '质量评分';

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json;charset=UTF-8', 'Cache-Control': 'no-store' },
  });
}
function shard(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return 's' + (h % KEY_COUNT);
}

async function rate(req, env, ctx) {
  let body;
  try { body = JSON.parse(await req.text()); } catch { return json({ ok: false, error: 'bad json' }, 400); }
  const ratings = (body && body.ratings) || {};
  const byShard = {};
  let n = 0;
  for (const [id, v] of Object.entries(ratings)) {
    if (!/^rec[A-Za-z0-9]{5,}$/.test(id)) continue;
    (byShard[shard(id)] ||= {})[id] = Math.max(0, Math.min(10, Number(v) | 0));
    n++;
  }
  if (!n) return json({ ok: true, taken: 0 });
  if (!env.MB) return json({ ok: false, error: 'KV 未绑定' }, 500);
  try {
    await Promise.all(Object.entries(byShard).map(async ([k, add]) => {
      const cur = (await env.MB.get(k, 'json')) || {};
      Object.assign(cur, add);
      await env.MB.put(k, JSON.stringify(cur));
    }));
  } catch (e) {
    return json({ ok: false, error: 'kv: ' + (e && e.message) }, 500);
  }
  ctx.waitUntil(env.MB.put('meta', JSON.stringify({ updated: new Date().toISOString(), ver: body.ver || '' })).catch(() => null));
  if (env.FEISHU_APP_ID) ctx.waitUntil(pushToFeishu(env, ctx).catch(e => console.log('feishu sync:', e.message)));
  return json({ ok: true, taken: n });
}

async function stats(env) {
  if (!env.MB) return json({ ok: false, error: 'KV 未绑定' }, 500);
  let count = 0;
  for (let i = 0; i < KEY_COUNT; i++) {
    const v = await env.MB.get('s' + i, 'json');
    if (v) count += Object.keys(v).length;
  }
  const meta = (await env.MB.get('meta', 'json')) || {};
  return json({ count, updated: meta.updated || '', hasFeishu: !!env.FEISHU_APP_ID });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/rate') {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type' } });
      if (request.method === 'POST') return rate(request, env, ctx);
      return stats(env);
    }
    if (url.pathname === '/api/sync') return json(await pushToFeishu(env, ctx));
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(pushToFeishu(env, ctx).catch(e => console.log('cron sync:', e.message)));
  },
};

/* ───────── 飞书回写（只写有变化的；撤销评分置空而不是写 0） ───────── */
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
export async function pushToFeishu(env, ctx) {
  if (!env.FEISHU_APP_ID || !env.FEISHU_APP_SECRET) return { ok: false, error: 'missing feishu secrets' };
  if (!env.MB) return { ok: false, error: 'missing KV' };
  const all = {};
  const parts = await Promise.all(Array.from({ length: KEY_COUNT }, (_, i) => env.MB.get('s' + i, 'json')));
  for (const v of parts) if (v) for (const [k, n] of Object.entries(v)) all[k] = n;
  const ids = Object.keys(all);
  if (!ids.length) return { ok: true, checked: 0, updated: 0 };

  const token = await feishuToken(env);
  const extra = encodeURIComponent(JSON.stringify({ bitablePerm: { tableId: TABLE, rev: 1 } }));
  const cur = {};
  let page = '';
  do {
    const body = { automatic_fields: false };
    if (page) body.page_token = page;
    const d = await feishu(token, `/bitable/v1/apps/${BASE}/tables/${TABLE}/records/search?page_size=500&extra=${extra}`, 'POST', body);
    if (d.code !== 0) return { ok: false, error: d.msg, code: d.code };
    for (const it of ((d.data && d.data.items) || [])) cur[it.record_id] = Number((it.fields || {})[FIELD]) || 0;
    page = d.data && d.data.has_more ? d.data.page_token : '';
  } while (page);

  const jobs = [];
  let missing = 0;
  for (const id of ids) {
    if (!(id in cur)) { missing++; continue; }
    const want = all[id];
    if (want === cur[id]) continue;
    jobs.push({ record_id: id, fields: { [FIELD]: want > 0 ? want : null } });
  }
  let updated = 0;
  for (let i = 0; i < jobs.length; i += 100) {
    const chunk = jobs.slice(i, i + 100);
    const d = await feishu(token, `/bitable/v1/apps/${BASE}/tables/${TABLE}/records/batch_update?extra=${extra}`, 'POST', { records: chunk });
    if (d.code === 0) updated += chunk.length;
    else console.log('batch_update fail', d.code, d.msg);
  }
  return { ok: true, checked: ids.length, updated, missing };
}
