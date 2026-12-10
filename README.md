# 错题库 · Mistake Bank

> 每天从飞书「错题库」抓 50 道带图的错题；**答案默认遮罩**，点「看答案」才展开；每道题可打 1~10 分，评分存云端并每天回写飞书「质量评分」。

## 现在的链路（2026-12-08 改为零成本方案）

```
飞书多维表格（错题库）
   │  本机抓题（scripts/fetch.py，飞书 App 凭证走环境变量）
   ▼
public/ ──拼装──► out/ ──push──► Cloudflare Pages 项目 mistake-bank（主站）
                                   │ GitHub Pages 免费托管（图片也走 GitHub）
                                   ▼
                         https://mistake-bank.pages.dev/
                                   │ 打分
                                   ▼
                    Cloudflare Worker + KV（免费额度）
                                   │ cron 每 15 分钟
                                   ▼
                        飞书「质量评分」字段
```

### 为什么不再用 GitHub Actions

账号账单问题导致所有 workflow 直接拒绝启动（`The job was not started because
recent account payments have failed`）。所以：

- **抓题挪到本机**：`python scripts/localrun.py`（可挂 Windows 计划任务）。
- **发布走静态托管**：GitHub Pages 对公开仓免费，不消耗 Actions 分钟数。
- **评分走 Cloudflare Worker**：免费额度（10 万请求/天、KV 10 万读/1 千写/天），
  飞书凭证放在 Worker secret 里，不会暴露给页面。

## 抓题规则

- 排序：题目出处带 **⚠️** 的优先 → 「第几级」低的优先（1 级 > 2 级 > …，不抓「🗑」）。
- **⚠️ 标记每天会变**，所以每次运行都重新读表、重新排序，不缓存。
- 已抓过的按 `record_id` 去重，每天推的是新题。

## 当前状态（2026-12-10）

- ✅ 主站 https://mistake-bank.pages.dev/ （55 题，遮罩/展开/打分/灯箱实测通过）。`mistake-bank-final` 是上一版遗留站，同一个 `scripts/deploy_pages.py` 加 `--project mistake-bank-final` 才会动它。
- 🩹 2026-12-10 巡检修复：状态栏不再永远停在「正在检查云端…」（未配 `MB_API` 时直接显示「离线评分」且不再白发 `/api/rate` 拿 405）；评分圆点 18px → 22px（手机 26px、竖排防错位）；浅色模式小字 `--ink-3` 提到 4.5:1 以上；页脚/标题去掉不实文案与 `+08:00` 尾巴；`index.html` 链接改 `./` 少一跳 308。
- ⚠️ **评分云同步未接通**：页面能打分、分会存本机浏览器并从队列补推，但静态站没有运行时，`POST /api/rate` 返回 405，所以分数不进飞书。已知三条走不通的路（2026-12-09 实测，勿再试）：① `*.workers.dev` 本机 DNS 被污染；② Pages Direct Upload 既不执行 `_worker.js` 也不编译 `functions/`；③ 账号无托管 zone，Worker 绑不了自定义域名。要接通只有两条：在 Cloudflare 面板把 Pages 项目连 GitHub（可跑运行时），或用 wrangler 上传（本机 npm 装不上）。
- ⏸ `.github/workflows/` 两个旧 workflow 保留但不会跑（账号账单故障）；恢复后需要先确认它们不会覆盖本机发布的内容。

## 常用命令

```bash
python scripts/fetch.py                      # 只抓题（写 public/data/items.json + public/img/）
python scripts/publish.py --out out --api https://<worker>.workers.dev --gh
python scripts/deploy_pages.py --src out          # 发布到 Cloudflare Pages（走 REST API，不用 wrangler）
python scripts/publish.py --out out --verify https://mistake-bank.pages.dev/
python scripts/localrun.py --limit 50 --api https://<worker>.workers.dev
```

`--api` 只传一次，之后记在 `.localrun.json` 里。

## Worker 部署（一次性）

```bash
cd worker
npx wrangler kv namespace create MB          # 把返回的 id 填进 wrangler.toml
npx wrangler secret put FEISHU_APP_ID
npx wrangler secret put FEISHU_APP_SECRET
npx wrangler deploy
```

部署后把 `https://mistake-bank-api.<账号>.workers.dev` 传给 `publish.py --api`。

## 文件说明

```
scripts/fetch.py         抓题：读表 → 排序（⚠️ 优先、级别低优先）→ 下载题目/答案原图
scripts/publish.py       拼装 out/（index.head + index.body → index.html，注入 API 与版本号）
scripts/localrun.py      本机一键：抓题 + 拼装 + 推公开仓
scripts/push_ratings.py  旧链路（Actions 时代，保留但已停用）
worker/src/index.js      评分接口 + 飞书回写（含 /stats、/sync）
public/                  页面源码（app.js 打分先落 localStorage 再推云端）
```

`public/index.head.html` + `public/index.body.html` 是页面模板；拼装时注入
`MB_API`（Worker 地址）和 `MB_VER`（版本号，用于 `app.js?v=` 破缓存）。

## 评分规则

- 打分后 0.7 秒自动推云端；**推失败就留在本机队列**，下次打开页面自动补推。
- 撤销评分（再点同一个分）会推 `0`，云端把飞书字段置空，而不是写 0。
- 云端只写**有变化**的记录，不刷新其它字段。

## 隐私

- 题目在公开仓里 ⇒ 站点「有链接才能看」，且 `robots.txt` 全站 Disallow。
- 飞书 App 凭证只在环境变量 / Worker secret 里，不进代码、不进仓库。
- 答案在页面上默认模糊遮罩。
