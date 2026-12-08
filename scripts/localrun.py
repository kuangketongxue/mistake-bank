#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""localrun.py —— 本机一键：抓题 → 拼装 → 推到公开静态仓（不需要 GitHub Actions）。

每天由 Windows 计划任务调用（见 install_task.ps1），也可以手动跑：
    python scripts/localrun.py                 # 抓 50 道 + 发布
    python scripts/localrun.py --limit 10      # 少抓点试水
    python scripts/localrun.py --api https://xxx.workers.dev   # 带上评分云端地址

为什么不再用 Actions：账号账单问题导致所有 workflow 直接拒绝启动，
而这件事完全可以在自己电脑上做完再 push —— 静态托管（GitHub Pages）本身免费。
"""
import argparse, json, os, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PY = sys.executable
STATE = ROOT / ".localrun.json"


def sh(*args, env=None):
    print("$", " ".join(str(a) for a in args), flush=True)
    subprocess.run([str(a) for a in args], cwd=ROOT, check=True, env=env)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", default=os.environ.get("DAILY_LIMIT", "50"))
    ap.add_argument("--api", default=os.environ.get("MB_API", ""))
    ap.add_argument("--no-push", action="store_true")
    a = ap.parse_args()

    # 记住上次用的 API 地址，下次不用再传
    if a.api:
        STATE.write_text(json.dumps({"api": a.api}, ensure_ascii=False), encoding="utf-8")
    elif STATE.exists():
        a.api = json.loads(STATE.read_text(encoding="utf-8")).get("api", "")

    env = dict(os.environ)
    env["DAILY_LIMIT"] = str(a.limit)
    sh(PY, "scripts/fetch.py", env=env)
    sh(PY, "scripts/publish.py", "--out", "out", "--api", a.api, "--gh")
    print("完成。", flush=True)


if __name__ == "__main__":
    main()
