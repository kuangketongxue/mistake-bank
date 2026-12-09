#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""publish.py —— 把 public/ 拼装成可发布的站点目录（零成本发布管线的「发」那一步）。

为什么要这一层（2026-12-08）：
  · GitHub Actions 因账号账单停摆，抓题不能再靠云端定时任务 ⇒ 抓题挪到本机；
  · 静态站又必须在两处同时可读：
      ① Cloudflare Pages（新站，带 Worker 评分接口）
      ② GitHub 公开仓 kuangketongxue/mistake-bank-site（图片走 GitHub，不占 Pages 流量）
    两处要的是同一份文件，于是「拼装」只做一次，再由 --down / --gh 分发。

拼装内容：
  index.head.html + <script>MB_API / MB_VER</script> 注入 + index.body.html → index.html
  （模板分开是为了让抓题机每天都能换一个带版本号的 app.js 地址，绕开 CDN 缓存）

用法：
  python scripts/publish.py --out out --api https://xxx.workers.dev
  python scripts/publish.py --out out --api https://xxx.workers.dev --gh
  python scripts/publish.py --out out --verify https://kuangketongxue.github.io/mistake-bank-site/
"""
import argparse, json, os, shutil, subprocess, sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUB = ROOT / "public"
CST = timezone(timedelta(hours=8))

# 产物里这些不进发布目录
SKIP_FILES = {"index.head.html", "index.body.html", "items.json"}
SKIP_DIRS = {"data"}


def stamp():
    return datetime.now(CST).strftime("%Y%m%d%H%M")


def build_index(api: str, ver: str) -> str:
    head = (PUB / "index.head.html").read_text(encoding="utf-8")
    body = (PUB / "index.body.html").read_text(encoding="utf-8")
    # 2026-12-08：默认空串 = 前端自动用同源 /api（Pages Function），无需外部域名
    head = head.replace('var MB_API = "";    /* MB_API_BOOTSTRAP */',
                        f'var MB_API = {json.dumps(api or "")};')
    head = head.replace('var MB_VER = "";    /* MB_VER_BOOTSTRAP */',
                        f'var MB_VER = {json.dumps(ver)};')
    # 版本化 app.js：每天一个新 URL，CDN 永远不会拿旧文件
    body = body.replace('src="js/app.js"', f'src="js/app.js?v={ver}"')
    return head + body


def assemble(out: Path, api: str, ver: str):
    """装配发布目录。只清理自己产出过的文件，绝不 rm 整个目录
    （2026-12-08：沙箱把 rmtree 转成回收站，遇到占用/不支持就抛错，就地覆盖更稳）。"""
    out.mkdir(parents=True, exist_ok=True)
    for p in list(out.iterdir()):
        if p.name == "img":          # img 单独增量同步下面处理
            continue
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)
        else:
            try:
                p.unlink()
            except OSError:
                pass
    for p in PUB.iterdir():
        if p.is_dir() and p.name in SKIP_DIRS:
            continue
        if p.is_dir():
            shutil.copytree(p, out / p.name, dirs_exist_ok=True)
        elif p.name not in SKIP_FILES:
            shutil.copy2(p, out / p.name)
    # data/items.json 单独放行（抓题脚本刚写好的那份）
    (out / "data").mkdir(exist_ok=True)
    src_items = PUB / "data" / "items.json"
    if src_items.exists():
        shutil.copy2(src_items, out / "data" / "items.json")
        d = json.loads(src_items.read_text(encoding="utf-8"))
        print(f"  题目 {d.get('count', 0)} 条（本批新增 {d.get('new_count', 0)}）", flush=True)
    else:
        print("  ⚠️ 没有 public/data/items.json，发布目录会是空站", flush=True)
    (out / "index.html").write_text(build_index(api, ver), encoding="utf-8")
    # 别让搜索引擎抓到私人题库
    (out / "robots.txt").write_text("User-agent: *\nDisallow: /\n", encoding="utf-8")
    print(f"✓ 拼装 {out}（{sum(1 for _ in out.rglob('*') if _.is_file())} 个文件）", flush=True)


def push_gh(out: Path, repo: str, branch: str = "main"):
    """把 out/ 整体推到公开仓。用临时 git 目录，不污染本仓历史。"""
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        shutil.copytree(out, td / "w")
        run = lambda *a, **k: subprocess.run(a, cwd=td / "w", check=True, **k)
        run("git", "init", "-q", "-b", branch)
        run("git", "remote", "add", "origin", f"https://github.com/{repo}.git")
        (td / "w" / ".nojekyll").write_text("", encoding="utf-8")
        run("git", "add", "-A")
        run("git", "-c", "user.name=kuangketongxue",
            "-c", "user.email=kuangketongxue@users.noreply.github.com",
            "commit", "-qm", f"publish {stamp()}")
        run("git", "push", "-q", "-f", "origin", f"{branch}:{branch}")
    print(f"✓ 已推到 https://github.com/{repo}（{branch}）", flush=True)


def verify(home: str):
    import urllib.request
    keys = ["", "data/items.json", "js/app.js", "style.css"]
    ok = True
    for k in keys:
        u = home.rstrip("/") + "/" + k
        try:
            with urllib.request.urlopen(u, timeout=30) as r:
                n = len(r.read())
            print(f"  {r.status} {n:>8} B  {u}", flush=True)
            if n < 100:
                ok = False
        except Exception as e:  # noqa: BLE001
            print(f"  ✗ {u}  {e}", flush=True)
            ok = False
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="out")
    ap.add_argument("--api", default=os.environ.get("MB_API", ""), help="Worker 地址")
    ap.add_argument("--ver", default=stamp())
    ap.add_argument("--gh", action="store_true", help="顺便推到公开静态仓")
    ap.add_argument("--repo", default="kuangketongxue/mistake-bank-site")
    ap.add_argument("--verify", default="", help="发布后拉一遍 URL 自检")
    a = ap.parse_args()

    out = Path(a.out)
    if not out.is_absolute():
        out = ROOT / out
    assemble(out, a.api, a.ver)
    if a.gh:
        push_gh(out, a.repo)
    if a.verify:
        print("自检：", flush=True)
        sys.exit(0 if verify(a.verify) else 1)


if __name__ == "__main__":
    main()
