# -*- coding: utf-8 -*-
"""v0.35.0：曲谱分享页（只读）—— 不用登录、不用装 App，打开就能看简谱 / 五线谱、听试听。

生成的是一份完整独立的 HTML（CSS / 播放器 JS / 五线谱引擎 abcjs 全部内联，简谱 SVG 直接嵌在页面里）：
  · 在线打开：GET /s/{token}
  · 下载成文件发给别人：GET /s/{token}?dl=1 → 单个 .html，微信 / QQ 传过去离线也能看简谱、能试听；
    abcjs 内嵌在 server/vendor/abcjs-basic-min.js（完全离线可用），缺文件时退回 CDN。\n    在线打开：GET /s/{token}（本机）或 GitHub Pages 公网地址（v0.37.0，手机 / 电脑都能打开）。
"""
import base64 as _b64
import html as _html
import json
import pathlib

_ABCJS_CACHE = {"s": None, "tried": False}

# v0.80.0：分享页试听改用真实钢琴采样（web/samples/piano，随包分发的合法授权样本）。
# 每 6 个半音取 1 个锚点（共 15 个，约 0.5 MB base64），按最近锚点 + playbackRate 变调覆盖 A0–C8；
# 直接内嵌到 HTML，离线单文件 / 微信 / QQ 打开都能播，不依赖网络、不再用三角波合成主音。
_PIANO_ANCHORS = list(range(21, 106, 6))          # 21,27,...,105
_PIANO_BANK_CACHE = {"s": None}


def _piano_bank_data():
    if _PIANO_BANK_CACHE["s"] is not None:
        return _PIANO_BANK_CACHE["s"]
    out = {}
    try:
        base = pathlib.Path(__file__).resolve().parent.parent / "web" / "samples" / "piano"
        for a in _PIANO_ANCHORS:
            f = base / f"{a}.mp3"
            try:
                if f.exists():
                    raw = f.read_bytes()
                    if raw:
                        out[str(a)] = _b64.b64encode(raw).decode("ascii")
            except Exception:
                continue
    except Exception:
        out = {}
    _PIANO_BANK_CACHE["s"] = out
    return out


def _abcjs_inline():
    """内嵌 abcjs（MIT，6.4.4）：五线谱视图断网 / 国内 CDN 抽风时也能画出来。"""
    if _ABCJS_CACHE["tried"]:
        return _ABCJS_CACHE["s"]
    _ABCJS_CACHE["tried"] = True
    try:
        f = pathlib.Path(__file__).resolve().parent / "vendor" / "abcjs-basic-min.js"
        if f.exists():
            js = f.read_text(encoding="utf-8")
            if js.strip():
                # 只在真的出现 </script 时打断（abcjs 6.4.4 本身没有）；不能全局替换 "</"，
                # 那会把源码里的正则 /<\/g 改成 /<\\/g 直接语法错误
                js = js.replace("</script", "<\\/script").replace("</SCRIPT", "<\\/SCRIPT")
                _ABCJS_CACHE["s"] = "<script>\n" + js + "\n</script>\n"
    except Exception:
        _ABCJS_CACHE["s"] = None
    return _ABCJS_CACHE["s"]


def _esc(s):
    return _html.escape(str(s or ""), quote=True)


def _fmt_sec(sec):
    try:
        sec = float(sec or 0)
    except Exception:
        sec = 0.0
    if sec <= 0:
        return ""
    m, s = divmod(int(round(sec)), 60)
    return (f"{m}:{s:02d}") if m else f"{s} 秒"


def build_share_html(payload: dict) -> str:
    """payload 来自 main._share_payload：title / bpm / keyName / timeSig / notes / abc / jianpuSvg ..."""
    title = payload.get("title") or "未命名"
    bpm = int(round(float(payload.get("bpm") or 100)))
    key_name = payload.get("keyName") or "C"
    ts = payload.get("timeSig") or {"beats": 4, "unit": 4}
    try:
        ts_txt = f"{int(ts.get('beats', 4))}/{int(ts.get('unit', 4))}"
    except Exception:
        ts_txt = "4/4"
    notes = payload.get("notes") or []
    n_count = len(notes)
    dur_txt = _fmt_sec(payload.get("audioSec") or 0)
    hand = payload.get("hand") or "both"
    hand_txt = {"right": "右手分谱", "left": "左手分谱"}.get(hand, "双手合谱")

    # 播放器只需要音符 / 速度 / 网格；SVG 和 ABC 直接分别嵌到页面与 JS 常量里，避免重复存两份大字符串
    client = {
        "bpm": bpm,
        "gridSubdiv": int(payload.get("gridSubdiv") or 4),
        "notes": notes,
        "abc": payload.get("abc") or "",
    }
    js_data = json.dumps(client, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    svg = payload.get("jianpuSvg") or ""
    if not svg:
        svg = ('<div class="empty-svg">这份分享暂时没有简谱图像，可切换「五线谱」查看，或直接点下方播放试听。</div>')
    else:
        # 只嵌入 SVG 本身（<svg …>…</svg>），多余内容不信任
        i0 = svg.find("<svg")
        i1 = svg.rfind("</svg>")
        if i0 >= 0 and i1 > i0:
            svg = svg[i0:i1 + 6]
        else:
            svg = f'<div class="empty-svg">{_esc(svg[:200])}</div>'

    has_notes = bool(notes)

    meta_chips = [
        f"<span><b>{n_count}</b> 音</span>",
        f"<span>1={_esc(key_name)}</span>",
        f"<span><b>{bpm}</b> BPM</span>",
        f"<span>{_esc(ts_txt)}</span>",
        f"<span>{_esc(hand_txt)}</span>",
    ]
    if dur_txt:
        meta_chips.append(f"<span>{_esc(dur_txt)}</span>")

    abc_inline = _abcjs_inline() or ""
    player_html = ""
    piano_bank_js = "{}"
    if has_notes:
        bank = _piano_bank_data()
        piano_bank_js = json.dumps(bank, separators=(",", ":"))
        player_html = """
  <div class="player" id="player">
    <button id="playBtn" class="pbtn" type="button" aria-label="播放或停止试听">▶ 播放</button>
    <div class="pbody">
      <div class="ptrack" id="ptrack" title="点击可跳到对应位置（播放中立即从该处续播）"><i id="pfill"></i></div>
      <div class="ptime"><span id="pcur">0:00</span><span id="ptot">--:--</span></div>
    </div>
    <span class="pnote" id="pnote">真实钢琴音色</span>
  </div>"""

    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#f4f1ea">
<title>{_esc(title)} · 谱刻分享</title>
<style>
  :root {{
    --ink:#1A1D23; --faint:#8C93A1; --accent:#2F5BD0; --paper:#FFFFFF;
    --bg:#F4F1EA; --line:rgba(26,29,35,.09); --card:#FFFFFF;
  }}
  * {{ box-sizing:border-box; }}
  html,body {{ margin:0; padding:0; }}
  body {{
    font-family:"Noto Serif SC","Songti SC","STSong","SimSun",Georgia,serif;
    color:var(--ink); background:var(--bg);
    background-image:radial-gradient(1200px 500px at 50% -180px, rgba(47,91,208,.10), transparent 70%);
    min-height:100vh; padding-bottom:96px;
    -webkit-font-smoothing:antialiased;
  }}
  .top {{
    display:flex; align-items:center; justify-content:space-between; gap:12px;
    max-width:1080px; margin:0 auto; padding:16px 18px 6px;
  }}
  .brand {{ font-size:15px; font-weight:700; letter-spacing:.5px; display:flex; align-items:baseline; gap:7px; }}
  .brand small {{ font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; font-size:10.5px; letter-spacing:2.2px; color:var(--faint); font-weight:600; }}
  .tag {{
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
    font-size:11px; color:var(--accent); border:1px solid rgba(47,91,208,.35);
    padding:3px 9px; border-radius:99px; background:rgba(47,91,208,.06); white-space:nowrap;
  }}
  main {{ max-width:1080px; margin:0 auto; padding:0 14px; }}
  .hero {{ text-align:center; padding:18px 8px 10px; }}
  .hero h1 {{
    margin:0 0 13px; font-size:clamp(22px,4.6vw,34px); font-weight:700; line-height:1.28;
    word-break:break-word; letter-spacing:.5px;
  }}
  .meta {{
    display:flex; flex-wrap:wrap; justify-content:center; gap:7px 8px;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    font-size:12px; color:#5B6270;
  }}
  .meta span {{ background:rgba(255,255,255,.72); border:1px solid var(--line); padding:4px 10px; border-radius:99px; white-space:nowrap; }}
  .meta b {{ color:var(--ink); font-weight:650; }}
  .tabs {{
    display:flex; justify-content:center; gap:6px; margin:14px auto 12px;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  }}
  .tabs button {{
    appearance:none; border:1px solid var(--line); background:rgba(255,255,255,.7); color:#4A5160;
    font-size:13px; font-weight:600; padding:7px 18px; border-radius:99px; cursor:pointer; transition:all .16s;
  }}
  .tabs button.on {{ background:var(--ink); color:#fff; border-color:var(--ink); box-shadow:0 4px 14px rgba(26,29,35,.18); }}
  .card {{
    background:var(--card); border:1px solid var(--line); border-radius:16px;
    box-shadow:0 10px 36px rgba(26,29,35,.08), 0 1px 0 rgba(255,255,255,.7) inset;
    overflow:hidden; padding:10px 10px 12px;
  }}
  .sheet {{ overflow-x:auto; -webkit-overflow-scrolling:touch; padding:4px 2px; }}
  .sheet.hide {{ display:none; }}
  .jp-inner {{ min-width:720px; }}
  .jp-inner svg {{ width:100%; height:auto; display:block; max-width:1120px; margin:0 auto; }}
  #staff {{ min-height:120px; }}
  .hint {{ padding:26px 14px; text-align:center; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; font-size:13px; color:var(--faint); line-height:1.7; }}
  .hint.hide {{ display:none; }}
  .empty-svg {{ padding:38px 16px; color:var(--faint); font-size:13px; text-align:center; }}
  footer {{ text-align:center; color:var(--faint); font-size:12px; padding:22px 16px 8px; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; }}
  .player {{
    position:fixed; left:50%; transform:translateX(-50%); bottom:16px; z-index:20;
    width:min(720px, calc(100% - 24px));
    display:flex; align-items:center; gap:12px;
    background:rgba(22,25,32,.92); color:#fff; border-radius:16px; padding:11px 14px;
    box-shadow:0 14px 40px rgba(10,14,28,.35), 0 1px 0 rgba(255,255,255,.12) inset;
    backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px);
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  }}
  .player .pbtn {{
    appearance:none; border:0; cursor:pointer; flex:none;
    background:linear-gradient(180deg,#5B84F2,#2F5BD0); color:#fff; font-size:13.5px; font-weight:700;
    padding:9px 16px; border-radius:11px; min-width:88px; letter-spacing:.5px;
    box-shadow:0 4px 14px rgba(47,91,208,.45);
  }}
  .player .pbtn:active {{ transform:scale(.97); }}
  .player .pbtn.stop {{ background:linear-gradient(180deg,#F07979,#D9534F); box-shadow:0 4px 14px rgba(217,83,79,.4); }}
  .pbody {{ flex:1; min-width:0; }}
  .ptrack {{ height:8px; background:rgba(255,255,255,.18); border-radius:99px; overflow:hidden; cursor:pointer; }}
  .ptrack i {{ display:block; height:100%; width:0%; background:linear-gradient(90deg,#7EA0FF,#BFD2FF); border-radius:99px; }}
  .ptime {{ display:flex; justify-content:space-between; font-size:10.5px; color:rgba(255,255,255,.62); margin-top:4px; font-variant-numeric:tabular-nums; }}
  .pnote {{ flex:none; font-size:10.5px; color:rgba(255,255,255,.5); white-space:nowrap; }}
  @media (max-width:420px) {{ .pnote {{ display:none; }} }}
  @media (max-width:560px) {{
    .card {{ border-radius:13px; padding:6px 4px 8px; }}
    .jp-inner {{ min-width:660px; }}
    .player {{ gap:9px; padding:9px 10px; bottom:10px; border-radius:14px; }}
    .player .pbtn {{ min-width:78px; padding:8px 12px; font-size:13px; }}
  }}
  @media print {{
    body {{ background:#fff; padding:0; }}
    .top,.tabs,.player,footer {{ display:none !important; }}
    .card {{ border:0; box-shadow:none; padding:0; }}
    .jp-inner {{ min-width:0; }}
  }}
</style>
</head>
<body>
  <header class="top">
    <div class="brand">谱刻 <small>PICKSCORE</small></div>
    <span class="tag">只读分享谱</span>
  </header>
  <main>
    <section class="hero">
      <h1>{_esc(title)}</h1>
      <div class="meta">{''.join(meta_chips)}</div>
    </section>
    <div class="tabs" role="tablist">
      <button type="button" class="on" data-v="jp" role="tab" aria-selected="true">简谱</button>
      <button type="button" data-v="staff" role="tab" aria-selected="false">五线谱</button>
    </div>
    <section class="card">
      <div class="sheet" id="vJp"><div class="jp-inner">{svg}</div></div>
      <div class="sheet hide" id="vStaff">
        <div id="staff"></div>
        <div class="hint hide" id="staffMsg"></div>
      </div>
    </section>
    <footer>由 谱刻 PICKSCORE 生成 · 只读分享页 · 看谱试听都在这儿，改谱请回原站</footer>
  </main>
{player_html}
{abc_inline}<script>
(function(){{
  var S = {js_data};
  /* ---------- 视图切换 ---------- */
  var tabs = document.querySelectorAll('.tabs button');
  var vJp = document.getElementById('vJp'), vStaff = document.getElementById('vStaff');
  var abcState = 0, staffDone = false;   /* 0 未加载 / 1 加载中 / 2 失败 / 3 已渲染 */
  tabs.forEach(function(b){{
    b.addEventListener('click', function(){{
      tabs.forEach(function(x){{ x.classList.remove('on'); x.setAttribute('aria-selected','false'); }});
      b.classList.add('on'); b.setAttribute('aria-selected','true');
      var v = b.getAttribute('data-v');
      vJp.classList.toggle('hide', v !== 'jp');
      vStaff.classList.toggle('hide', v !== 'staff');
      if (v === 'staff') showStaff();
    }});
  }});
  function loadAbc(cb){{
    if (window.ABCJS) return cb(null);
    if (abcState === 2) return cb(new Error('load'));
    if (abcState === 1) {{ setTimeout(function(){{ loadAbc(cb); }}, 180); return; }}
    abcState = 1;
    var urls = [
      'https://fastly.jsdelivr.net/npm/abcjs@6.4.4/dist/abcjs-basic-min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/abcjs/6.4.4/abcjs-basic-min.js'
    ];
    var i = 0;
    (function next(){{
      if (i >= urls.length){{ abcState = 2; return cb(new Error('load')); }}
      var s = document.createElement('script');
      s.src = urls[i++];
      s.onload = function(){{ abcState = 3; cb(null); }};
      s.onerror = next;
      document.head.appendChild(s);
    }})();
  }}
  function showStaff(){{
    if (staffDone) return;
    var msg = document.getElementById('staffMsg');
    if (!S.abc){{ msg.textContent = '这份谱没有五线谱数据，请看简谱，或直接点下方播放试听。'; msg.classList.remove('hide'); return; }}
    loadAbc(function(err){{
      if (err || !window.ABCJS){{
        msg.textContent = '五线谱渲染库没加载出来（这份是旧版分享页或离线文件缺少内嵌库）。先看简谱吧，试听不受影响。';
        msg.classList.remove('hide'); return;
      }}
      try {{
        window.ABCJS.renderAbc('staff', S.abc, {{
          responsive: 'resize', staffwidth: 880, scale: 1.05,
          paddingtop: 8, paddingbottom: 8, paddingleft: 4, paddingright: 4
        }});
        staffDone = true;
      }} catch (e) {{
        msg.textContent = '五线谱渲染出错，请查看简谱（试听不受影响）。';
        msg.classList.remove('hide');
      }}
    }});
  }}

  /* ---------- 试听播放器：内嵌真实钢琴采样（离线可播；按最近锚点变调） ---------- */
  var btn = document.getElementById('playBtn');
  if (!btn) return;
  var fillEl = document.getElementById('pfill'), curEl = document.getElementById('pcur'),
      totEl = document.getElementById('ptot'), track = document.getElementById('ptrack');
  var sub = S.gridSubdiv || 4, bpm = S.bpm || 100;
  var unit = 60 / bpm / sub;
  var notes = (S.notes || []).map(function(a){{
    return {{ s: a[0] * unit, d: a[1] * unit, m: a[2], v: a[3] || 80 }};
  }});
  var total = 0;
  notes.forEach(function(n){{ if (n.s + n.d > total) total = n.s + n.d; }});
  if (total <= 0){{ btn.style.display = 'none'; return; }}
  function fmt(t){{
    t = Math.max(0, t);
    var m = Math.floor(t / 60), s = Math.floor(t % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }}
  totEl.textContent = fmt(total);

  var PB = {piano_bank_js};
  var ac = null, playing = false, busy = false, from0 = 0, ctx0 = 0, raf = 0, voices = [];
  var bank = null, bankP = null, bankAc = null;
  function b64buf(b64){{
    var bin = atob(b64), n = bin.length, u8 = new Uint8Array(n);
    for (var i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  }}
  function ensureBank(ctx){{
    if (bank && bank.length) return Promise.resolve(bank);
    if (bankP && bankAc === ctx) return bankP;
    bankAc = ctx;
    var keys = Object.keys(PB);
    if (!keys.length) return Promise.resolve([]);
    bankP = Promise.all(keys.map(function(k){{
      try {{
        return ctx.decodeAudioData(b64buf(PB[k])).then(function(ab){{ return {{ m: parseInt(k, 10), buf: ab }}; }}).catch(function(){{ return null; }});
      }} catch (e) {{ return Promise.resolve(null); }}
    }})).then(function(list){{
      list = list.filter(Boolean).sort(function(a, b){{ return a.m - b.m; }});
      if (list.length) bank = list;
      return list;
    }});
    return bankP;
  }}
  function pickAnchor(m){{
    if (!bank || !bank.length) return null;
    if (m <= bank[0].m) return bank[0];
    if (m >= bank[bank.length - 1].m) return bank[bank.length - 1];
    var best = bank[0], bd = 999;
    for (var i = 0; i < bank.length; i++){{
      var d = Math.abs(bank[i].m - m);
      if (d < bd) {{ bd = d; best = bank[i]; if (d === 0) break; }}
    }}
    return best;
  }}
  function stop(reset, keepAc){{
    playing = false;
    cancelAnimationFrame(raf);
    voices.forEach(function(o){{ try {{ o.stop(0); }} catch (e) {{}} }});
    voices = [];
    if (!keepAc && ac){{ try {{ ac.close(); }} catch (e) {{}} ac = null; }}
    btn.textContent = '▶ 播放'; btn.classList.remove('stop');
    if (reset !== false){{ fillEl.style.width = '0%'; curEl.textContent = '0:00'; }}
  }}
  function schedule(offset){{
    var now = ac.currentTime + 0.07;
    ctx0 = now; from0 = offset;
    for (var i = 0; i < notes.length; i++){{
      var n = notes[i];
      if (n.s + n.d <= offset) continue;
      var an = pickAnchor(n.m);
      if (!an) continue;
      var t0 = now + Math.max(0, n.s - offset);
      var dur = Math.max(0.07, n.d - Math.max(0, offset - n.s));
      var src = ac.createBufferSource();
      src.buffer = an.buf;
      src.playbackRate.value = Math.pow(2, (n.m - an.m) / 12);
      var g = ac.createGain();
      var peak = Math.max(0.05, Math.min(0.42, (0.16 + 0.34 * Math.min(1, n.v / 110)) * 0.62));
      var relStart = t0 + Math.max(0.1, dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.008);
      g.gain.setValueAtTime(peak, Math.max(t0 + 0.009, relStart));
      g.gain.exponentialRampToValueAtTime(0.0001, relStart + 0.32);
      src.connect(g); g.connect(master);
      src.start(t0);
      src.stop(relStart + 0.36);
      voices.push(src);
    }}
  }}
  var master = null;
  function tick(){{
    if (!playing) return;
    var t = ac.currentTime - ctx0 + from0;
    var p = Math.min(1, t / total);
    fillEl.style.width = (p * 100).toFixed(2) + '%';
    curEl.textContent = fmt(Math.min(t, total));
    if (t >= total + 0.35){{ stop(true); return; }}
    raf = requestAnimationFrame(tick);
  }}
  function play(from){{
    if (playing || busy) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC){{ alert('这个浏览器不支持网页试听，请换个浏览器（Chrome / Edge / Safari）。'); return; }}
    busy = true;
    btn.disabled = true;
    btn.textContent = '加载音色…';
    ac = new AC();
    if (ac.state === 'suspended'){{ try {{ ac.resume(); }} catch (e) {{}} }}
    var myAc = ac;
    ensureBank(ac).then(function(list){{
      busy = false;
      btn.disabled = false;
      if (ac !== myAc) return;
      if (!list || !list.length){{
        try {{ ac.close(); }} catch (e) {{}}
        ac = null;
        btn.textContent = '▶ 播放';
        alert('真实钢琴音色加载失败，请刷新页面或换浏览器重试。');
        return;
      }}
      master = ac.createGain();
      master.gain.value = 0.78;
      var comp = ac.createDynamicsCompressor();
      comp.threshold.value = -14; comp.knee.value = 22; comp.ratio.value = 3;
      comp.attack.value = 0.005; comp.release.value = 0.22;
      master.connect(comp); comp.connect(ac.destination);
      schedule(from || 0);
      playing = true;
      btn.textContent = '■ 停止'; btn.classList.add('stop');
      tick();
    }});
  }}
  btn.addEventListener('click', function(){{
    if (playing) stop(true); else play(0);
  }});
  if (track) track.addEventListener('click', function(e){{
    var r = track.getBoundingClientRect();
    var p = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    var to = p * total;
    if (playing){{ stop(false); setTimeout(function(){{ play(to); }}, 30); }}
    else {{ fillEl.style.width = (p * 100).toFixed(2) + '%'; curEl.textContent = fmt(to); play(to); }}
  }});
  window.addEventListener('pagehide', function(){{ if (playing) stop(true); }});
}})();
</script>
</body>
</html>
"""