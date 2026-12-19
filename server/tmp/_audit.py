# -*- coding: utf-8 -*-
"""拾谱 · 代码体检：静态扫描 + 前后端一致性核对（只读，不改文件）。"""
import ast
import io
import os
import re
import sys
from collections import Counter, defaultdict

ROOT = r"D:\拾谱"
SRV = os.path.join(ROOT, "server")
WEB = os.path.join(ROOT, "web")
OUT = os.path.join(SRV, "tmp", "_audit_report.txt")

lines = []
def P(s=""):
    lines.append(s)

PY_FILES = ["main.py", "beats.py", "xml_gen.py", "jianpu.py", "hands.py", "chords.py", "config.py"]
SKIP_FILES = {"bench.py", "bench_fast.py", "bench_std.py", "_run_full.py", "_smoke.py",
              "_smoke2.py", "_jp_test.py", "_probe_audio.py", "_rebuild.py", "_run_moon.py", "_sep_test.py"}

P("=" * 70)
P("拾谱 · 代码体检报告")
P("=" * 70)

total_lines = 0
funcs_all = []
issues = defaultdict(list)

for fn in PY_FILES:
    path = os.path.join(SRV, fn)
    if not os.path.exists(path):
        issues["文件缺失"].append(fn)
        continue
    src = io.open(path, encoding="utf-8").read()
    n = src.count("\n") + 1
    total_lines += n
    try:
        tree = ast.parse(src)
    except SyntaxError as e:
        issues["语法错误"].append(f"{fn}:{e.lineno} {e.msg}")
        continue

    funcs = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            ln = (node.end_lineno or node.lineno) - node.lineno + 1
            funcs.append((node.name, node.lineno, ln))
        elif isinstance(node, ast.ClassDef):
            funcs.append(("class:" + node.name, node.lineno,
                          (node.end_lineno or node.lineno) - node.lineno + 1))
    funcs_all.extend((fn,) + f for f in funcs)

    # 重复函数/类名
    names = [f[0] for f in funcs]
    for name, c in Counter(names).items():
        if c > 1 and not name.startswith("class:"):
            issues["同文件重复定义"].append(f"{fn}: {name} ×{c}")

    # 单文件超长函数
    for name, ln0, ln in funcs:
        if ln > 150:
            issues["超长函数(>150行)"].append(f"{fn}:{ln0} {name} = {ln} 行")

    # 未使用的 import（粗判：名字是否在源码其它位置出现）
    imported = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                imported[(a.asname or a.name.split(".")[0])] = node.lineno
        elif isinstance(node, ast.ImportFrom):
            for a in node.names:
                if a.name == "*":
                    continue
                imported[(a.asname or a.name)] = node.lineno
    body_wo_imports = re.sub(r"^\s*(from\s+\S+\s+)?import\s+.*$", "", src, flags=re.M)
    for name, ln0 in imported.items():
        if not re.search(r"\b%s\b" % re.escape(name), body_wo_imports):
            issues["未使用的 import"].append(f"{fn}:{ln0} {name}")

    # bare except / except: pass
    for i, line in enumerate(src.split("\n"), 1):
        s = line.strip()
        if re.match(r"^except\s*:", s):
            issues["裸 except"].append(f"{fn}:{i}")
        if re.match(r"^except\s+Exception( as \w+)?\s*:", s):
            issues["except Exception"].append(f"{fn}:{i}")
    # TODO / FIXME / XXX / 调试残留
    for i, line in enumerate(src.split("\n"), 1):
        if re.search(r"\b(TODO|FIXME|XXX|HACK)\b", line):
            issues["TODO/FIXME"].append(f"{fn}:{i} {line.strip()[:80]}")
    # print 调试输出（服务端应走 log）
    pr = [i for i, l in enumerate(src.split("\n"), 1)
          if re.match(r"^\s*print\(", l)]
    if pr:
        issues["print 调试残留"].append(f"{fn}: {len(pr)} 处 {pr[:8]}")

# 跨文件重复定义（同名函数出现在多个模块）
by_name = defaultdict(set)
for fn, name, ln0, ln in funcs_all:
    if not name.startswith("class:"):
        by_name[name].add(fn)
for name, files in by_name.items():
    if len(files) > 1 and not name.startswith("__") and name not in {"main", "run"}:
        issues["跨文件同名函数"].append(f"{name}: {sorted(files)}")

P()
P(f"[规模] 后端 6 个核心模块合计 {total_lines} 行；函数/类 {len(funcs_all)} 个")
for fn in PY_FILES:
    path = os.path.join(SRV, fn)
    if os.path.exists(path):
        P(f"  {fn:<14} {io.open(path, encoding='utf-8').read().count(chr(10))+1:>5} 行")

P()
P("[问题清单]")
if not issues:
    P("  无")
for k in ["语法错误", "文件缺失", "同文件重复定义", "跨文件同名函数", "未使用的 import",
          "裸 except", "except Exception", "超长函数(>150行)", "TODO/FIXME", "print 调试残留"]:
    v = issues.get(k, [])
    if not v:
        continue
    P(f"  ▼ {k}（{len(v)}）")
    for item in v[:40]:
        P(f"      {item}")

# ---- 版本号一致性 ----
P()
P("[版本号一致性]")
main_src = io.open(os.path.join(SRV, "main.py"), encoding="utf-8").read()
ver_consts = re.findall(r'(?:version|CACHE_VERSION|VERSION)\s*=\s*"([^"]+)"', main_src)
P(f"  main.py 版本常量: {sorted(set(ver_consts))}")
idx = io.open(os.path.join(WEB, "index.html"), encoding="utf-8").read()
web_vers = re.findall(r"[?&]v=([0-9.]+)", idx) + re.findall(r"v([0-9]+\.[0-9]+\.[0-9]+)", idx)
P(f"  index.html 内出现: {sorted(set(web_vers))}")
readme = os.path.join(SRV, "README.md")
if os.path.exists(readme):
    first = io.open(readme, encoding="utf-8").readline().strip()
    P(f"  README 标题: {first}")

# ---- 路由 vs 前端 fetch ----
P()
P("[接口核对]")
routes = re.findall(r'@app\.(get|post)\("([^"]+)"', main_src)
P(f"  后端路由 {len(routes)} 个：")
for m, p in routes:
    P(f"    {m.upper():<4} {p}")
js = io.open(os.path.join(WEB, "app.js"), encoding="utf-8").read()
fe = sorted(set(re.findall(r"['\"`](/api/[a-zA-Z0-9\-_/]+)", js)))
P(f"  前端调用 {len(fe)} 个：")
for p in fe:
    # 路由模板里的 {占位} 去掉再比：前端拼接路径（'/api/sample/' + timbre + '/' + a）只截到 '/api/sample/'（v0.23.0）
    hit = any(p == rp or p.startswith(rp) or p.startswith(re.sub(r"\{[^}]+\}/?", "", rp)) for _, rp in routes)
    P(f"    {p}  {'✓' if hit else '✗ 后端无此路由'}")

# ---- 磁盘与缓存 ----
P()
P("[运行数据]")
cache = os.path.join(SRV, "cache")
if os.path.isdir(cache):
    files = [f for f in os.listdir(cache)]
    size = sum(os.path.getsize(os.path.join(cache, f)) for f in files
               if os.path.isfile(os.path.join(cache, f)))
    P(f"  cache: {len(files)} 条 / {size/1024/1024:.1f} MB")
for sub in ("tmp", "models"):
    d = os.path.join(SRV, sub)
    if os.path.isdir(d):
        tf = [os.path.join(r, f) for r, _, fs in os.walk(d) for f in fs]
        size = sum(os.path.getsize(f) for f in tf)
        P(f"  {sub}: {len(tf)} 文件 / {size/1024/1024:.1f} MB")
for f in ("app.js", "index.html", "style.css"):
    p = os.path.join(WEB, f)
    if os.path.exists(p):
        P(f"  web/{f}: {io.open(p, encoding='utf-8').read().count(chr(10))+1} 行")

txt = "\n".join(lines)
io.open(OUT, "w", encoding="utf-8", newline="\n").write(txt)
sys.stdout.reconfigure(encoding="utf-8")
print(txt)