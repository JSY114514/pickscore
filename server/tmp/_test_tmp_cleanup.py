# -*- coding: utf-8 -*-
"""v0.21.1 启动清理回归：_cleanup_old_tmp 只清 mkdtemp 残留，不碰回归夹具目录。

历史坑：旧实现「tmp 下所有超期目录一律 rmtree」，而 midi_test / midi_bad /
midi_png / stress 这些回归夹具目录也在 tmp 里 —— 只要 2 天没被写入，
下次重启就被整目录删掉，user_notes8.json、midi_test/*.mid 全没。
"""
import os
import pathlib
import shutil
import sys
import tempfile
import time

sys.path.insert(0, r"D:\拾谱\server")
import main as M  # noqa: E402

FAIL = []


def ck(name, cond, extra=""):
    print(("  OK   " if cond else "  FAIL ") + name + ("  " + extra if extra else ""))
    if not cond:
        FAIL.append(name)


OLD = time.time() - 5 * 86400
sand = pathlib.Path(tempfile.mkdtemp(prefix="ps_cleanup_test_"))
orig_tmp = M.TMP


def mk(name, old=True, inner=None):
    d = sand / name
    d.mkdir()
    if inner:
        (d / inner).write_text("x", encoding="utf-8")
    if old:
        os.utime(d, (OLD, OLD))
    return d


try:
    M.TMP = sand

    # ① 名字判据
    rx = M._TMP_DIR_RE
    ck("tmpabcdef12 匹配 mkdtemp 残留", bool(rx.match("tmpabcdef12")))
    ck("tmp9x_yzab1 匹配（含下划线/数字）", bool(rx.match("tmp9x_yzab1")))
    ck("midi_bad 不匹配", not rx.match("midi_bad"))
    ck("midi_test 不匹配", not rx.match("midi_test"))
    ck("tmp 太短不匹配", not rx.match("tmp"))
    ck("tmp123 太短不匹配", not rx.match("tmp123"))
    ck("tmpXXXXXXXXX 太长不匹配", not rx.match("tmpabcdef123"))

    # ② 搭沙盘
    leak_empty = mk("tmpab12cd34")
    leak_file = mk("tmp9x_yzab1", inner="in.wav")
    fixture_bad = mk("midi_bad", inner="user_notes8.json")
    fixture_test = mk("midi_test", inner="waltz_34_D.mid")
    fixture_png = mk("midi_png", inner="v21_left_top.png")
    fresh_leak = mk("tmpfresh123", old=False)
    old_file = sand / "user_notes8.json"
    old_file.write_text("{}", encoding="utf-8")
    os.utime(old_file, (OLD, OLD))

    # ③ days=0 关闭清理：什么都不动
    n0 = M._cleanup_old_tmp(0)
    ck("days=0 返回 0", n0 == 0)
    ck("days=0 不删残留目录", leak_empty.exists() and leak_file.exists())

    # ④ days=2：只删 2 个超期 mkdtemp 残留
    n = M._cleanup_old_tmp(2)
    ck("清理计数 = 2", n == 2, f"n={n}")
    ck("超期空残留目录被删", not leak_empty.exists())
    ck("超期带文件残留目录被删", not leak_file.exists())
    ck("midi_bad 夹具目录保留", fixture_bad.exists() and (fixture_bad / "user_notes8.json").exists())
    ck("midi_test 夹具目录保留", fixture_test.exists() and (fixture_test / "waltz_34_D.mid").exists())
    ck("midi_png 基线目录保留", fixture_png.exists() and (fixture_png / "v21_left_top.png").exists())
    ck("未超期 mkdtemp 目录保留", fresh_leak.exists())
    ck("tmp 根下旧文件不受影响", old_file.exists())

    # ⑤ 再跑一次幂等
    n2 = M._cleanup_old_tmp(2)
    ck("再跑一次计数 = 0（幂等）", n2 == 0, f"n={n2}")
    ck("夹具目录仍在", fixture_bad.exists() and fixture_test.exists())
finally:
    M.TMP = orig_tmp
    shutil.rmtree(sand, ignore_errors=True)

print()
if FAIL:
    print(f"FAIL {len(FAIL)} 项: {FAIL}")
    sys.exit(1)
print("全部通过")