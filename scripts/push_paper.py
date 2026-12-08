#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""push_paper.py —— 每天 21:00 把「明天要做的卷子」附件推到飞书私聊（平板可直接打开）。

数据链路（全部走开放平台 API，云端运行，电脑不开机也能跑）：
  1. 【新】解决实际问题：科目=化学（可配）且 模考日期=明天 的记录；
  2. 每条记录的「卷子」名称 →【新】物料里 一级分类=科目 且 二级项目=卷子名 的那条；
  3. 取它的「附件（文件）」file_token → 下载二进制 → 上传成 IM 文件 → 发到指定会话。

幂等说明：定时触发一天一次；手动 workflow_dispatch 重跑会重发一次（消息会重复，
文件不会丢）。谁先到 21:00 谁先发。
"""
import json, os, sys, urllib.parse, urllib.request, uuid
from datetime import datetime, timedelta, timezone

BASE = "DcJzbLadCaGbGws2ZekchGHhnVe"
T_SOLVE = "tblGfD1ea4lapy70"      # 【新】解决实际问题
T_MATERIAL = "tbl9TaQXMV0XUkjy"   # 【新】物料
APP_ID = os.environ.get("FEISHU_APP_ID", "")
APP_SECRET = os.environ.get("FEISHU_APP_SECRET", "")
CHAT_ID = os.environ.get("PUSH_CHAT_ID", "")
SUBJECTS = [s.strip() for s in os.environ.get("PUSH_SUBJECTS", "化学").split(",") if s.strip()]
TEST_FILE_TOKEN = os.environ.get("TEST_FILE_TOKEN", "")
TZ = timezone(timedelta(hours=8))


def req(path, token=None, data=None, headers=None, method=None, raw=False):
    url = "https://open.feishu.cn/open-apis" + path
    h = dict(headers or {})
    if token:
        h["Authorization"] = "Bearer " + token
    body = None
    if data is not None:
        body = data if isinstance(data, bytes) else json.dumps(data).encode("utf-8")
        h.setdefault("Content-Type", "application/json; charset=utf-8")
    r = urllib.request.Request(url, data=body, headers=h, method=method or ("POST" if body is not None else "GET"))
    with urllib.request.urlopen(r, timeout=120) as resp:
        b = resp.read()
        return b if raw else json.loads(b.decode("utf-8"))


def get_token():
    d = req("/auth/v3/tenant_access_token/internal",
            data={"app_id": APP_ID, "app_secret": APP_SECRET})
    if d.get("code") != 0:
        raise SystemExit(f"取 token 失败：{d.get('msg')}")
    return d["tenant_access_token"]


def search_records(token, table, conditions):
    """search 接口翻页拉全；conditions 用原始 API 的 condition 结构。"""
    out, page_token = [], ""
    while True:
        body = {"filter": {"conjunction": "and", "conditions": conditions}}
        if page_token:
            body["page_token"] = page_token
        d = req(f"/bitable/v1/apps/{BASE}/tables/{table}/records/search", token, body)
        if d.get("code") != 0:
            raise SystemExit(f"读表失败 {table}：{d.get('code')} {d.get('msg')}")
        dd = d.get("data") or {}
        out += dd.get("items") or []
        if not dd.get("has_more"):
            break
        page_token = dd.get("page_token")
    return out


def first_select(v):
    """select 字段返回 ['值']，取第一个。"""
    if isinstance(v, list) and v:
        return str(v[0])
    return str(v or "")


def download_media(token, file_token, table_id):
    # 这个 base 开了高级权限：下载素材必须带 extra 鉴权参数，否则 HTTP 400
    # （与 fetch.py 的做法一致，extra 里 tableId 指向附件所在表）。
    extra = urllib.parse.quote(json.dumps({"bitablePerm": {"tableId": table_id, "rev": 1}}))
    return req(f"/drive/v1/medias/{file_token}/download?extra={extra}", token,
               headers={"Content-Type": "application/json; charset=utf-8"}, raw=True)


def upload_im_file(token, filename, data):
    """multipart 上传成 IM 文件，返回 file_key。"""
    boundary = uuid.uuid4().hex
    parts = []
    for name, val in (("file_type", "stream"), ("file_name", filename)):
        parts.append(("--" + boundary,
                      f'Content-Disposition: form-data; name="{name}"\r\n\r\n{val}').encode("utf-8"))
    parts.append(("--" + boundary,
                  f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
                  "Content-Type: application/octet-stream\r\n\r\n").encode("utf-8") + data)
    parts.append(("--" + boundary + "--", b""))
    body = b"\r\n".join(parts)
    d = req("/im/v1/files", token, body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    if d.get("code") != 0:
        raise SystemExit(f"上传 IM 文件失败：{d.get('code')} {d.get('msg')}")
    return d["data"]["file_key"]


def send(token, chat_id, msg_type, content):
    d = req(f"/im/v1/messages?receive_id_type=chat_id", token,
            {"receive_id": chat_id, "msg_type": msg_type, "content": json.dumps(content, ensure_ascii=False)})
    if d.get("code") != 0:
        raise SystemExit(f"发消息失败：{d.get('code')} {d.get('msg')}")


def main():
    if not (APP_ID and APP_SECRET):
        raise SystemExit("缺 FEISHU_APP_ID / FEISHU_APP_SECRET")
    if not CHAT_ID:
        raise SystemExit("缺 PUSH_CHAT_ID（机器人与你的会话 oc_ 开头）")
    token = get_token()

    # —— 测试模式：直接把指定的一个附件推过去，验证全链路 ——
    if TEST_FILE_TOKEN:
        data = download_media(token, TEST_FILE_TOKEN, T_MATERIAL)
        fk = upload_im_file(token, "化学卷链路测试.pdf", data)
        send(token, CHAT_ID, "file", {"file_key": fk})
        print("✅ 测试：附件已推到会话", CHAT_ID)
        return

    import sys
    tomorrow = (datetime.now(TZ) + timedelta(days=1)).strftime("%Y-%m-%d")
    if len(sys.argv) > 1 and sys.argv[1].strip():
        tomorrow = sys.argv[1].strip()   # 手动指定要推哪一天
    conds = [{"field_name": "科目", "operator": "is", "value": SUBJECTS}]
    records = search_records(token, T_SOLVE, conds)
    todays = []
    for r in records:
        exam = str((r.get("fields") or {}).get("模考日期") or "")
        if exam[:10] == tomorrow:
            todays.append(r)
    if not todays:
        print(f"{tomorrow} 没有排 {SUBJECTS} 的卷子，今天不用推。")
        return

    # 卷子名 → 物料附件
    sent, missing = [], []
    seen_tokens = set()
    for r in todays:
        f = r.get("fields") or {}
        paper = first_select(f.get("卷子"))
        subject = first_select(f.get("科目"))
        if not paper:
            continue
        mats = search_records(token, T_MATERIAL, [
            {"field_name": "一级分类", "operator": "is", "value": [subject]},
            {"field_name": "二级项目", "operator": "is", "value": [paper]},
        ])
        files = []
        for m in mats:
            for a in (m.get("fields") or {}).get("附件（文件）") or []:
                tk = a.get("file_token")
                if tk and tk not in seen_tokens:
                    seen_tokens.add(tk)
                    files.append((tk, a.get("name") or tk))
        if not files:
            missing.append(f"{subject} · {paper}")
            continue
        head = f"📘 明天（{tomorrow}）要做的卷子：{paper}"
        send(token, CHAT_ID, "text", {"text": head})
        for tk, name in files:
            data = download_media(token, tk, T_MATERIAL)
            fk = upload_im_file(token, name, data)
            send(token, CHAT_ID, "file", {"file_key": fk})
            sent.append(f"{paper} · {name}")

    print(f"✅ 已推 {len(sent)} 个附件", "；".join(sent[:6]))
    if missing:
        print(f"⚠️ 物料里没找到附件：{'；'.join(missing)}")


if __name__ == "__main__":
    main()
