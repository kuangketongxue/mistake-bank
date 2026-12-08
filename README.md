# 错题库 · Mistake Bank

> 每天从飞书「错题库」抓 50 道带图的错题，题目+答案成对展示；**答案默认遮罩**，点「看答案」才展开；每道题可给质量打 1~10 分，评分同步到私有仓。

## 抓题规则

- 排序：题目出处带 **⚠️** 的优先 → 「第几级」低的优先（1 级 > 2 级 > …，不抓「🗑」）。
- **⚠️ 标记每天会变**，所以每次运行都重新读表、重新排序，不缓存。
- 已抓过的按 `record_id` 去重，每天推的是新题。
- 只存题目原图和答案原图。

## 结构

```
scripts/fetch.py          每天抓题（飞书多维表格 API + 附件下载）
public/                   站点（静态，参考万星日报纸感风格）
  index.html / style.css / js/app.js
  data/items.json         题目索引
  img/*.png|jpg           题目图 / 答案图
```

## 每日自动

`.github/workflows/daily.yml` 每天定时跑 `python scripts/fetch.py`，需要仓库 secrets：
- `FEISHU_APP_ID`
- `FEISHU_APP_SECRET`

## 评分

前端把每道题的 1~10 分写进浏览器 localStorage，配了令牌就同步到私有仓 `data/mistake-ratings.json`：
- 打分后 0.7 秒自动推；**打开页面时只要本地有评分也会补推一次**（2026-12-08 修：
  此前仓库名写错成 `kuangketongxue/kuangketongxue`，同步一直 404，评分从未真正上云）；
- 每天 18:30 / 21:00 / 23:00（北京）由 GitHub Actions 跑 `scripts/push_ratings.py`，
  把评分与表里「质量评分」比对后**只写有变化的记录**，不刷新其它字段。

## 隐私

- 凭证只在环境变量，不进代码、不进仓库。
- 答案在页面上默认模糊遮罩。
- 建议把本站点放在需要登录的环境，或加 Cloudflare Access。
