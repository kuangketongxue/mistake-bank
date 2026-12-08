#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fetch.py —— 每天从飞书「错题库」抓 50 道题，下载题目原图 + 答案原图，生成本地数据。

规则（2026-12-07 用户定）：
  · 每天 50 条；
  · 排序：题目出处带 ⚠️ 的优先，其次「第几级」低的优先（1 < 2 < 3 < 4 < 5，🗑 不要）；
  · ⚠️ 标记每天会变 ⇒ 每次都重新读表、重新排序，不缓存排序结果；
  · 已经抓过的跳过（seen.json 按 record_id 去重），保证每天推的是新题；
  · 只要图片原图和答案原图；答案默认不展示，由前端遮罩。

凭证：FEISHU_APP_ID / FEISHU_APP_SECRET（环境变量，绝不写进仓库）。
"""
import json, os, urllib.parse, urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

BASE = "DcJzbLadCaGbGws2ZekchGHhnVe"      # 人生管理系统 base（wiki 解析结果）
TABLE = "tbljDPBXGNEZnEA1"                # 错题库
APP_ID = os.environ.get("FEISHU_APP_ID", "")
APP_SECRET = os.environ.get("FEISHU_APP_SECRET", "")
DAILY = int(os.environ.get("DAILY_LIMIT", "50"))

ROOT = Path(__file__).resolve().parent.parent
PUB = ROOT / "public"
DATA = PUB / "data"
IMG = PUB / "img"
SEEN = DATA / "seen.json"


def api(path, token, raw=False):
    req = urllib.request.Request("https://open.feishu.cn/open-apis" + path,
                                 headers={"Authorization": "Bearer " + token})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read() if raw else json.loads(r.read().decode("utf-8"))


def get_token():
    body = json.dumps({"app_id": APP_ID, "app_secret": APP_SECRET}).encode()
    req = urllib.request.Request(
        "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
        data=body, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=30) as r:
        d = json.loads(r.read().decode("utf-8"))
    if d.get("code") != 0:
        raise RuntimeError(f"取 token 失败：{d.get('msg')}")
    return d["tenant_access_token"]


def all_records(token):
    out, page = [], ""
    while True:
        q = f"/bitable/v1/apps/{BASE}/tables/{TABLE}/records?page_size=500"
        if page:
            q += "&page_token=" + urllib.parse.quote(page)
        d = api(q, token)
        dd = d.get("data") or {}
        out += dd.get("items") or []
        if not dd.get("has_more"):
            break
        page = dd.get("page_token")
    return out


def rich_text(v):
    """飞书文本字段可能是 [{text,type}] 富文本数组，取纯文本。"""
    if isinstance(v, list):
        return "".join(str(x.get("text", "")) for x in v if isinstance(x, dict))
    return str(v or "")


def level_rank(v):
    s = str(v or "").strip()
    if s in ("1", "2", "3", "4", "5"):
        return int(s)
    return 99  # 🗑 / 答案未知 / 空 都排最后


def has_warn(fields):
    return "⚠" in str(fields.get("题目出处") or "")


def download(token, file_token, dest):
    extra = json.dumps({"bitablePerm": {"tableId": TABLE, "rev": 1}})
    q = f"/drive/v1/medias/{file_token}/download?extra=" + urllib.parse.quote(extra)
    raw = api(q, token, raw=True)
    dest.write_bytes(raw)
    return len(raw)


def main():
    if not APP_ID or not APP_SECRET:
        raise SystemExit("缺 FEISHU_APP_ID / FEISHU_APP_SECRET")
    DATA.mkdir(parents=True, exist_ok=True)
    IMG.mkdir(parents=True, exist_ok=True)
    token = get_token()
    recs = all_records(token)
    print(f"全表 {len(recs)} 条", flush=True)

    seen = []
    if SEEN.exists():
        try:
            seen = json.loads(SEEN.read_text(encoding="utf-8"))
        except Exception:
            seen = []
    seen_set = set(seen)
    prev_items = []
    items_path = DATA / "items.json"
    if items_path.exists():
        try:
            prev_items = json.loads(items_path.read_text(encoding="utf-8")).get("items") or []
        except Exception:
            prev_items = []

    # 候选：有题目图+答案图、未抓过、级别有效
    # 2026-12-08（六杠杆 · 杠杆 5）：评分要真的影响抓题 —— 读本地评分，
    # 「自己打过低分」的题优先重推（说明质量差/需要重做），打过高分且已复看过的排最后。
    ratings_path = DATA / "mistake-ratings.json"
    ratings = {}
    if ratings_path.exists():
        try:
            ratings = json.loads(ratings_path.read_text(encoding="utf-8")) or {}
        except Exception:
            ratings = {}
    grep_seen = 0
    cand = []
    for r in recs:
        f = r["fields"]
        rid = r["record_id"]
        if rid in seen_set:
            continue
        q = f.get("错题提交处理处") or []
        a = f.get("答案提交处") or []
        if not q or not a:
            continue
        if level_rank(f.get("第几级")) == 99:
            continue
        cand.append(r)
    grep_seen = sum(1 for r in cand if r["record_id"] in ratings)

    def score_rank(rid):
        """评分 → 排序档位：0 分/未评 = 1（不额外优待），1~5 分 = 0（低分题最优先重推），
        6~10 分 = 2（已经评过不错，往后放）。"""
        v = int(ratings.get(rid) or 0)
        if 1 <= v <= 5:
            return 0
        if v >= 6:
            return 2
        return 1

    # 排序：⚠️ 优先 → 级别低优先 → 低分题优先 → 顺序稳定（按 record_id）
    cand.sort(key=lambda r: (0 if has_warn(r["fields"]) else 1,
                             level_rank(r["fields"].get("第几级")),
                             score_rank(r["record_id"]),
                             r["record_id"]))
    pick = cand[:DAILY]
    print(f"候选 {len(cand)} 条，本次取 {len(pick)} 条（其中带历史评分 {grep_seen} 条参与排序）", flush=True)

    new_items = []
    for r in pick:
        f = r["fields"]
        rid = r["record_id"]
        qf = (f.get("错题提交处理处") or [{}])[0]
        af = (f.get("答案提交处") or [{}])[0]
        qname = f"{rid}_q" + (".png" if "png" in qf.get("type", "") else ".jpg")
        aname = f"{rid}_a" + (".png" if "png" in af.get("type", "") else ".jpg")
        try:
            qs = download(token, qf["file_token"], IMG / qname)
            asz = download(token, af["file_token"], IMG / aname)
        except Exception as e:  # noqa: BLE001
            print(f"  跳过 {rid}：下载失败 {e}", flush=True)
            continue
        new_items.append({
            "id": rid,
            "source": rich_text(f.get("题目出处")),
            "level": str(f.get("第几级") or ""),
            "warn": has_warn(f),
            "subject": rich_text(f.get("科目")),
            "q_img": "img/" + qname,
            "a_img": "img/" + aname,
            "q_size": qs, "a_size": asz,
            "grabbed": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d"),
        })
        seen_set.add(rid)

    # 累积：新抓的放最前，保留历史（按用户习惯最多留 30 天≈1500 条）
    merged = (new_items + prev_items)[:1500]
    bl = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
    out = {"generated": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
           "batch": bl, "new_count": len(new_items), "count": len(merged), "items": merged}
    items_path.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    SEEN.write_text(json.dumps(sorted(seen_set), ensure_ascii=False), encoding="utf-8")
    print(f"✓ 新增 {len(new_items)} 条，累计 {len(merged)} 条 → public/data/items.json", flush=True)


if __name__ == "__main__":
    main()
