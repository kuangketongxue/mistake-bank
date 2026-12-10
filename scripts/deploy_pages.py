#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""deploy_pages.py —— 把 out/ 发布到 Cloudflare Pages（Direct Upload，纯 REST API，不用 wrangler）

2026-12-09 实测定版。踩过的坑都写在下面，改代码前先读：

🔴 ① asset key = BLAKE3( base64(文件字节) + 扩展名(含点) ) 的前 32 位十六进制。
     用 sha256 会让 check-missing 误判「已存在」→ 站点 500（本机实测连续 4 次 500 都栽在这）。
🔴 ② manifest 必须以 multipart 字段传，且 **不带 filename**；
     塞进 JSON body 会报 8000096「A manifest field was expected」，看着像参数名错，其实是格式错。
🔴 ③ 建部署前先 check-missing → upload → upsert-hashes，顺序反了 manifest 指向的 blob 是空的。
🔴 ④ 上传要逐文件发。整批 22MB 会被服务端掐断（URLError 10054）。
🔴 ⑤ Pages Direct Upload 不执行 _worker.js、也不编译 functions/ 目录 —— 想带后端必须用
     wrangler 上传（本机 wrangler 装不上，故本项目后端一律做成独立 Worker 另行部署）。

用法：
    export CLOUDFLARE_API_TOKEN=...
    python scripts/deploy_pages.py                    # 默认发 out/ → mistake-bank（线上主站）
    python scripts/deploy_pages.py --src out --project mistake-bank-final   # 旧站
"""
import argparse, base64, json, mimetypes, os, sys, time, urllib.error, urllib.request, uuid
from pathlib import Path

API = "https://api.cloudflare.com/client/v4"
ACC = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "7a84c953d97a586db1eaa6e0c13445fc")


def _token():
    t = os.environ.get("CLOUDFLARE_API_TOKEN", "")
    if not t:
        env = Path.home() / ".workbuddy" / ".secrets" / "tokens.env"
        if env.exists():
            for ln in env.read_text(encoding="utf-8").splitlines():
                if ln.startswith("CLOUDFLARE_API_TOKEN="):
                    t = ln.split("=", 1)[1].strip()
    if not t:
        raise SystemExit("缺 CLOUDFLARE_API_TOKEN（环境变量或 ~/.workbuddy/.secrets/tokens.env）")
    return t


TOK = _token()


def call(url, method="GET", body=None, ctype="application/json", token=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Authorization": "Bearer " + (token or TOK),
                                          "Content-Type": ctype})
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        return {"success": False, "_http": e.code, "_body": e.read().decode()[:400]}
    except Exception as e:                      # noqa: BLE001
        return {"success": False, "_err": str(e)[:200]}


def asset_key(suffix: str, raw: bytes) -> str:
    import blake3
    return blake3.blake3(base64.b64encode(raw) + suffix.encode()).hexdigest()[:32]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default="out")
    ap.add_argument("--project", default="mistake-bank")
    a = ap.parse_args()
    src = Path(a.src)
    if not src.exists():
        raise SystemExit(f"没有 {src}，先跑 scripts/publish.py --out {src}")

    files = sorted(p for p in src.rglob("*") if p.is_file())
    manifest, payload = {}, []
    for p in files:
        raw = p.read_bytes()
        k = asset_key(p.suffix, raw)
        manifest["/" + p.relative_to(src).as_posix()] = k
        payload.append({"key": k, "value": base64.b64encode(raw).decode(), "base64": True,
                        "metadata": {"contentType": mimetypes.guess_type(p.name)[0] or "application/octet-stream"}})
    print(f"{len(files)} 个文件")

    r = call(f"{API}/accounts/{ACC}/pages/projects/{a.project}/upload-token")
    if not r.get("success"):
        print("取 upload-token 失败：", r); return 1
    jwt = r["result"]["jwt"]

    r = call(f"{API}/pages/assets/check-missing", "POST", {"hashes": list(manifest.values())}, token=jwt)
    missing = set(r.get("result") or manifest.values())
    print(f"缺 {len(missing)} 个")
    todo = [x for x in payload if x["key"] in missing]
    for i, x in enumerate(todo, 1):
        for attempt in range(3):
            rr = call(f"{API}/pages/assets/upload", "POST", [x], token=jwt)
            if rr.get("success"):
                break
            time.sleep(1.5)
        else:
            print("上传失败", x["key"][:8], rr.get("_http") or rr.get("_err")); return 1
        if i % 20 == 0:
            print(f"  {i}/{len(todo)}", flush=True)
    if todo:
        call(f"{API}/pages/assets/upsert-hashes", "POST", {"hashes": [x["key"] for x in todo]}, token=jwt)

    b = "----" + uuid.uuid4().hex
    body = (f"--{b}\r\nContent-Disposition: form-data; name=\"manifest\"\r\n"
            f"Content-Type: application/json\r\n\r\n").encode() + json.dumps(manifest).encode() + b"\r\n"
    body += f"--{b}--\r\n".encode()
    r = call(f"{API}/accounts/{ACC}/pages/projects/{a.project}/deployments", "POST", None,
             ctype=f"multipart/form-data; boundary={b}", raw=body)
    if not r.get("success"):
        print("部署失败：", r); return 1
    print(f"✓ 已发布 → https://{a.project}.pages.dev")
    return 0


if __name__ == "__main__":
    sys.exit(main())
