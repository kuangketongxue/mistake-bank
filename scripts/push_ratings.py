#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""push_ratings.py —— 把评分写回飞书「错题库（错复）」表的「质量评分」字段。

数据链路：浏览器里给每题打 1~10 分 → data/mistake-ratings.json（本私有仓）
        → 本脚本读这份文件 → 与表里当前「质量评分」比对 → 只更新有变化的记录。

为什么只更新有变化的：评分文件是全量（含历史），每天无脑全量 PUT 会把
「更新时间」字段全部刷新，污染按时间排查的口径。

凭证：FEISHU_APP_ID / FEISHU_APP_SECRET（GitHub secrets，同 fetch.py）。
"""
import json, os, urllib.parse, urllib.request
from pathlib import Path

BASE = "DcJzbLadCaGbGws2ZekchGHhnVe"
TABLE = "tbljDPBXGNEZnEA1"          # 错题库（错复视图共用同一张表）
FIELD = "质量评分"                    # number
APP_ID = os.environ.get("FEISHU_APP_ID", "")
APP_SECRET = os.environ.get("FEISHU_APP_SECRET", "")

ROOT = Path(__file__).resolve().parent.parent
RATINGS = ROOT / "public" / "data" / "mistake-ratings.json"


def api(path, token, raw=False):
    req = urllib.request.Request("https://open.feishu.cn/open-apis" + path,
                                 headers={"Authorization": "Bearer " + token})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read() if raw else json.loads(r.read().decode("utf-8"))


def post(path, token, body):
    req = urllib.request.Request(
        "https://open.feishu.cn/open-apis" + path,
        data=json.dumps(body).encode("utf-8"),
        headers={"Authorization": "Bearer " + token,
                 "Content-Type": "application/json; charset=utf-8"},
        method="POST")
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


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


def main():
    if not APP_ID or not APP_SECRET:
        raise SystemExit("缺 FEISHU_APP_ID / FEISHU_APP_SECRET")
    if not RATINGS.exists():
        print("还没有评分文件（data/mistake-ratings.json），今天没东西可写。")
        return
    rates = json.loads(RATINGS.read_text(encoding="utf-8"))
    rates = {k: v for k, v in rates.items()
             if isinstance(v, (int, float)) and 1 <= float(v) <= 10}
    if not rates:
        print("评分文件是空的，今天没东西可写。")
        return

    token = get_token()
    records = all_records(token)
    known = {r["record_id"]: r for r in records}

    updates, skipped_missing, skipped_same = {}, [], []
    for rid, score in sorted(rates.items()):
        if rid not in known:
            skipped_missing.append(rid)
            continue
        cur = (known[rid].get("fields") or {}).get(FIELD)
        if isinstance(cur, (int, float)) and float(cur) == float(score):
            skipped_same.append(rid)
            continue
        updates[rid] = score

    print(f"评分 {len(rates)} 条 · 表内 {len(records)} 条 · "
          f"需更新 {len(updates)} · 已一致 {len(skipped_same)} · 表里找不到 {len(skipped_missing)}")

    if not updates:
        print("全部一致，不需要写。")
        return

    # batch_update 单批最多 500 条记录体；这里量小，直接一次发。
    body = {"records": [{"record_id": rid, "fields": {FIELD: score}}
                        for rid, score in updates.items()]}
    d = post(f"/bitable/v1/apps/{BASE}/tables/{TABLE}/records/batch_update", token, body)
    if d.get("code") != 0:
        raise SystemExit(f"写入失败：{d.get('code')} {d.get('msg')}")
    done = len((d.get("data") or {}).get("records") or [])
    print(f"✓ 已写入 {done} 条质量评分")


if __name__ == "__main__":
    main()
