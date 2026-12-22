# -*- coding: utf-8 -*-
"""升版本号：python _bump.py 0.43.0

v0.43.0：只替换「当前版本号」的精确位置（文档首行 / CACHE_VERSION / FastAPI version /
健康检查 version / 启动日志；index.html 的静态资源 ?v=、页脚与导航版本标记）。
以前对 main.py / index.html 做全文 str.replace，会把注释里历史版本的「v0.41.0 …」
一并改成新版本，代码史全乱；这里改成逐条正则，历史注释不再被误改。
"""
import io
import pathlib
import re
import sys

ROOT = pathlib.Path(r"D:\拾谱")
if len(sys.argv) < 2:
    raise SystemExit("用法: python _bump.py <新版本号> 例如 0.43.0")

NEW = sys.argv[1].strip()

s = io.open(ROOT / "server/main.py", encoding="utf-8").read()
m = re.search(r'CACHE_VERSION\s*=\s*"([\d.]+)"', s)
if not m:
    raise SystemExit("没找到 CACHE_VERSION，放弃")
OLD = m.group(1)
print(f"{OLD} -> {NEW}")
if OLD == NEW:
    raise SystemExit("版本号没变")

# (文件, 正则, 替换模板)；模板里的 {old}/{new} 用 format 填入
JOBS = [
    ("server/main.py", r'(拾谱后端 v)' + re.escape(OLD), r'\g<1>' + NEW),
    ("server/main.py", r'(CACHE_VERSION\s*=\s*")' + re.escape(OLD) + r'(")', r'\g<1>' + NEW + r'\g<2>'),
    ("server/main.py", r'(FastAPI\(title="拾谱 API", version=")' + re.escape(OLD) + r'(")', r'\g<1>' + NEW + r'\g<2>'),
    ("server/main.py", r'(拾谱后端 )' + re.escape(OLD) + r'( 启动)', r'\g<1>' + NEW + r'\g<2>'),
    ("server/main.py", r'("name": "pickscore", "version": ")' + re.escape(OLD) + r'(")', r'\g<1>' + NEW + r'\g<2>'),
    ("web/index.html", r'(\?v=)' + re.escape(OLD), r'\g<1>' + NEW),
    ("web/index.html", r'(id="verTag">v)' + re.escape(OLD) + r'(<)', r'\g<1>' + NEW + r'\g<2>'),
    ("web/index.html", r'(拾谱 PICKSCORE · v)' + re.escape(OLD), r'\g<1>' + NEW),
]
counts = {}
for rel, pat, rep in JOBS:
    p = ROOT / rel
    t = io.open(p, encoding="utf-8").read()
    t2, n = re.subn(pat, rep, t)
    counts[rel] = counts.get(rel, 0) + n
    if n:
        io.open(p, "w", encoding="utf-8", newline="").write(t2)

for rel, n in counts.items():
    print(f"{rel}: 精确替换 {n} 处")

print("\n--- 校验 ---")
for rel in ["server/main.py", "web/index.html"]:
    t = io.open(ROOT / rel, encoding="utf-8").read()
    key = ('CACHE_VERSION = "%s"' % NEW) if rel.endswith(".py") else ('?v=%s' % NEW)
    print(f"{rel}: {key} x{t.count(key)}")
print("提示：README / 技术说明书 / 研发日志 的历史条目不会被改；新版本段落请用 _doc_vXX.py 追加。")