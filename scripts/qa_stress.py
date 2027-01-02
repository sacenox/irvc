import argparse
import json
import os
import pathlib
import re
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import zlib


def make_png(width, height, primary, stripe, compress_level=6):
    rows = bytearray()
    for y in range(height):
        rows.append(0)
        use_stripe = ((y // 24) % 2) == 1
        r, g, b = stripe if use_stripe else primary
        row = bytes([r, g, b, 255]) * width
        rows.extend(row)

    def chunk(tag, data):
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(rows), compress_level))
        + chunk(b"IEND", b"")
    )


def make_mp4(dest):
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=duration=1:size=320x180:rate=15",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(dest),
        ],
        check=True,
    )


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class ApiClient:
    def __init__(self, base_url):
        self.base_url = base_url.rstrip("/")
        self.cookies = {}

    def _cookie_header(self):
        return "; ".join(f"{k}={v}" for k, v in self.cookies.items())

    def _store_cookies(self, resp):
        for header in resp.headers.get_all("Set-Cookie") or []:
            pair = header.split(";", 1)[0]
            if "=" in pair:
                k, v = pair.split("=", 1)
                self.cookies[k.strip()] = v.strip()

    def request(self, method, path, payload=None):
        data = None
        headers = {}
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if self.cookies:
            headers["Cookie"] = self._cookie_header()
        req = urllib.request.Request(
            f"{self.base_url}{path}", data=data, headers=headers, method=method
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            self._store_cookies(resp)
            raw = resp.read()
            if not raw:
                return None
            return json.loads(raw.decode("utf-8"))

    def upload(self, path, field, filename, content_type, data, extra_fields=None, method="POST"):
        boundary = f"----irvcqa{secrets.token_hex(8)}"
        parts = []
        for k, v in (extra_fields or {}).items():
            parts.append(
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{k}"\r\n\r\n'
                f"{v}\r\n".encode("utf-8")
            )
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{field}"; filename="{filename}"\r\n'
            f"Content-Type: {content_type}\r\n\r\n".encode("utf-8")
            + data
            + b"\r\n"
        )
        parts.append(f"--{boundary}--\r\n".encode("utf-8"))
        body = b"".join(parts)
        headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
        if self.cookies:
            headers["Cookie"] = self._cookie_header()
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=body,
            headers=headers,
            method=method,
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            self._store_cookies(resp)
            return json.loads(resp.read().decode("utf-8"))


class Browser:
    def __init__(self, session):
        self.session = session

    def run(self, *args, stdin_text=None, check=True):
        cmd = ["agent-browser", "--session", self.session, *args]
        res = subprocess.run(
            cmd,
            input=stdin_text,
            text=True,
            capture_output=True,
            timeout=30,
        )
        if check and res.returncode != 0:
            raise RuntimeError(
                f"agent-browser {' '.join(args)} failed ({res.returncode}): {res.stderr.strip() or res.stdout.strip()}"
            )
        return res.stdout.strip()

    def eval_json(self, js):
        wrapped = f"JSON.stringify((() => {{ {js} }})())"
        out = self.run("eval", "--stdin", stdin_text=wrapped)
        parsed = json.loads(out)
        if isinstance(parsed, str):
            return json.loads(parsed)
        return parsed

    def wait_for(self, predicate_js, timeout=8.0, interval=0.12, label="condition"):
        deadline = time.monotonic() + timeout
        last = None
        while time.monotonic() < deadline:
            last = self.eval_json(predicate_js)
            if last:
                return last
            time.sleep(interval)
        raise AssertionError(f"timed out waiting for {label} (last={last!r})")


class Runner:
    def __init__(self):
        self.results = []
        self.started = time.monotonic()

    def check(self, name, fn):
        t0 = time.monotonic()
        try:
            detail = fn()
            dt = time.monotonic() - t0
            self.results.append((name, True, dt, detail or ""))
            suffix = f" ({detail})" if detail else ""
            print(f"[PASS] {name} [{dt:.2f}s]{suffix}")
        except Exception as exc:
            dt = time.monotonic() - t0
            self.results.append((name, False, dt, str(exc)))
            print(f"[FAIL] {name} [{dt:.2f}s]: {exc}", file=sys.stderr)
            raise


def create_invite(binary, db_path, cwd):
    out = subprocess.check_output(
        [str(binary), "--db", str(db_path), "invite"],
        cwd=str(cwd),
        text=True,
    )
    m = re.search(r"invite token:\s*(\S+)", out)
    if not m:
        raise RuntimeError(f"could not parse invite token from: {out}")
    return m.group(1)


def wait_server(base_url, invite_token, server_proc, log_path, timeout=15.0):
    deadline = time.monotonic() + timeout
    url = f"{base_url}/api/invites/{invite_token}"
    while time.monotonic() < deadline:
        if server_proc.poll() is not None:
            log_text = log_path.read_text(errors="replace") if log_path.exists() else ""
            raise RuntimeError(f"irvc server exited ({server_proc.returncode}): {log_text}")
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.15)
    log_text = log_path.read_text(errors="replace") if log_path.exists() else ""
    raise RuntimeError(f"irvc server did not become ready at {base_url}: {log_text}")


def seed_world(base_url, tok_alice, tok_bob, tmpdir):
    alice = ApiClient(base_url)
    bob = ApiClient(base_url)
    alice.request(
        "POST",
        "/api/claim",
        {"token": tok_alice, "username": "alice", "password": "password123"},
    )
    bob.request(
        "POST",
        "/api/claim",
        {"token": tok_bob, "username": "bob", "password": "password123"},
    )

    channels = alice.request("GET", "/api/channels")
    general = next(c for c in channels if c["name"] == "general")
    gid = general["id"]
    alice.request("POST", "/api/channels", {"type": "text", "name": "stress-delete"})
    media_scroll = alice.request("POST", "/api/channels", {"type": "text", "name": "media-scroll"})
    msid = media_scroll["id"]

    wide_png = make_png(1200, 260, (46, 125, 198), (74, 152, 224))
    tall_png = make_png(260, 900, (186, 84, 118), (214, 114, 146))
    portrait_png = make_png(1000, 2400, (58, 112, 168), (92, 148, 204))
    mp4_path = tmpdir / "clip.mp4"
    make_mp4(mp4_path)
    mp4_bytes = mp4_path.read_bytes()

    wide_url = alice.upload("/api/upload", "file", "wide-banner.png", "image/png", wide_png)["url"]
    tall_url = alice.upload("/api/upload", "file", "tall-poster.png", "image/png", tall_png)["url"]
    portrait_url = alice.upload("/api/upload", "file", "huge-portrait.png", "image/png", portrait_png)["url"]
    video_url = alice.upload("/api/upload", "file", "clip.mp4", "video/mp4", mp4_bytes)["url"]

    for i in range(1, 111):
        sender = alice if i % 2 == 1 else bob
        sender.request(
            "POST",
            f"/api/channels/{gid}/messages",
            {"body": f"history-{i:03d} baseline message for paging and scroll pinning"},
        )

    dense_md = "\n".join(
        [
            "### Stress Matrix Report :shipit: :partyblob:",
            "",
            "| Service | Region | Latency (p99) | Throughput | Maintainer Notes |",
            "| --- | --- | --- | --- | --- |",
            "| gateway-edge-primary | eu-central-1 | 14.2 ms | 48,200 req/s | handles websocket fanout and auth tokens |",
            "| media-transcode-pool | us-east-1 | 83.7 ms | 1,940 jobs/min | validates PNG, JPEG, WebP, and MP4 streams |",
            "| thread-index-worker | ap-northeast-1 | 21.8 ms | 12,450 msg/s | indexes reply trees and unread counters |",
            "",
            "Inline tokens stay literal in code: `:shipit:` `:smile:` `:partyblob:` while live ones render :shipit: :smile:.",
            "",
            "```typescript",
            "export const stressPipelineSignature = 'wide_fenced_code_block_0123456789_abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMNOPQRSTUVWXYZ_end';",
            "```",
            "",
            "- level one item",
            "  - level two nested item with **bold** and *italic*",
            "    - level three detail",
            "",
            "> outer blockquote",
            ">> nested blockquote for stress verification",
        ]
    )
    reply_target = alice.request(
        "POST",
        f"/api/channels/{gid}/messages",
        {"body": "Unique target text for reply deduplication check #29"},
    )
    adjacent_reply = bob.request(
        "POST",
        f"/api/channels/{gid}/messages",
        {"body": "Direct adjacent reply right underneath target", "replyToId": reply_target["id"]},
    )
    intervening_msg = alice.request(
        "POST",
        f"/api/channels/{gid}/messages",
        {"body": "Unrelated message between target and later reply"},
    )
    quoted_reply = bob.request(
        "POST",
        f"/api/channels/{gid}/messages",
        {"body": "Non-adjacent reply that keeps the quoted snippet", "replyToId": reply_target["id"]},
    )

    dense_msg = alice.request("POST", f"/api/channels/{gid}/messages", {"body": dense_md})

    long_url = "https://example.invalid/" + "segment-" * 20 + "end"
    unbreakable = "SUPERLONGUNBREAKABLETOKEN" * 6
    wall_body = "\n\n".join(
        [
            f"Text wall paragraph 1 with link {long_url}",
            f"Unbreakable identifier: {unbreakable}",
            "Paragraph 3: " + ("The quick brown fox jumps over the lazy dog. " * 10),
            "Paragraph 4: " + ("Verification under dense real layouts catches regressions early. " * 8),
        ]
    )
    wall_msg = bob.request("POST", f"/api/channels/{gid}/messages", {"body": wall_body})

    reactions = [
        "👍",
        "👎",
        "❤️",
        "🔥",
        "🎉",
        "🚀",
        "👀",
        "😂",
        "🎯",
        "⚡",
        ":shipit:",
        ":partyblob:",
    ]
    for rx in reactions:
        alice.request("POST", f"/api/messages/{wall_msg['id']}/reactions", {"reaction": rx})
    for rx in reactions[:4]:
        bob.request("POST", f"/api/messages/{wall_msg['id']}/reactions", {"reaction": rx})

    media_body = "\n".join(
        [
            "Media stress bundle:",
            f"![wide-banner.png]({wide_url})",
            f"![tall-poster.png]({tall_url})",
            f"![clip.mp4]({video_url})",
        ]
    )
    media_msg = alice.request("POST", f"/api/channels/{gid}/messages", {"body": media_body})
    portrait_msg = bob.request(
        "POST",
        f"/api/channels/{gid}/messages",
        {"body": f"Large portrait sample:\n![huge-portrait.png]({portrait_url})"},
    )

    alice.request("POST", f"/api/messages/{dense_msg['id']}/pin")
    alice.request("POST", f"/api/messages/{media_msg['id']}/pin")

    tall_root_body = "\n".join(
        [
            "### Tall Thread Root Incident Postmortem :shipit:",
            "",
            "| Component | Owner | Status | Rollout Window | Tracking Reference |",
            "| --- | --- | --- | --- | --- |",
            "| thread-pane-layout | frontend | verified | 2026-Q4-window-alpha | ISSUE-22-TALL-ROOT-CAP |",
            "| markdown-table-wrap | frontend | verified | 2026-Q4-window-alpha | ISSUE-22-GFM-OVERFLOW |",
            "| overlay-escape-stack | frontend | verified | 2026-Q4-window-alpha | PR-20-REGRESSION-GUARD |",
            "",
            "```go",
            "func verifyThreadLayout(rootHeight, repliesHeight int) bool { return rootHeight > 0 && repliesHeight >= 160 }",
            "```",
            "",
            "- Root block item 1 with extended explanation to force tall root rendering",
            "- Root block item 2 with extended explanation to force tall root rendering",
            "- Root block item 3 with extended explanation to force tall root rendering",
            "",
            "> Remember that thread replies must stay visible and scrollable even when the root message has tables, code, and images.",
            "",
            f"![wide-banner.png]({wide_url})",
            f"![tall-poster.png]({tall_url})",
        ]
    )
    tall_root = alice.request("POST", f"/api/channels/{gid}/messages", {"body": tall_root_body})

    first_reply = bob.request(
        "POST",
        f"/api/channels/{gid}/messages",
        {"body": "thread-reply-1 confirming root scroll cap works", "threadRootId": tall_root["id"]},
    )
    alice_reply = alice.request(
        "POST",
        f"/api/channels/{gid}/messages",
        {
            "body": "thread-reply-2 alice editable reply in thread",
            "threadRootId": tall_root["id"],
            "replyToId": first_reply["id"],
        },
    )
    for idx in range(3, 7):
        sender = bob if idx % 2 == 1 else alice
        sender.request(
            "POST",
            f"/api/channels/{gid}/messages",
            {"body": f"thread-reply-{idx} visible reply body", "threadRootId": tall_root["id"]},
        )

    for i in range(1, 113):
        sender = alice if i % 2 == 1 else bob
        sender.request(
            "POST",
            f"/api/channels/{msid}/messages",
            {"body": f"scroll-history-{i:03d} message inside media-scroll channel"},
        )
    alice.request(
        "POST",
        f"/api/channels/{msid}/messages",
        {"body": f"### Tall media feed item 1\n![wide-banner.png]({wide_url})\n![tall-poster.png]({tall_url})"},
    )
    bob.request(
        "POST",
        f"/api/channels/{msid}/messages",
        {"body": f"### Tall media feed item 2\n![huge-portrait.png]({portrait_url})"},
    )
    media_scroll_last = alice.request(
        "POST",
        f"/api/channels/{msid}/messages",
        {"body": f"media-scroll-bottom-marker\n![clip.mp4]({video_url})"},
    )

    scroll_anchor = alice.request("POST", "/api/channels", {"type": "text", "name": "scroll-anchor"})
    said = scroll_anchor["id"]
    anchor_target = None
    for i in range(1, 126):
        sender = alice if i % 2 == 1 else bob
        body = f"anchor-msg-{i:03d} message for scroll stability verification"
        if i in (10, 20, 50, 70, 90):
            body += f"\n![tall-poster.png]({tall_url})"
        posted = sender.request("POST", f"/api/channels/{said}/messages", {"body": body})
        if i == 80:
            anchor_target = posted
    anchor_reply_bottom = bob.request(
        "POST",
        f"/api/channels/{said}/messages",
        {"body": "anchor-reply-bottom jumping back to 080", "replyToId": anchor_target["id"]},
    )
    thread_reply_target = None
    thread_reply_last = None
    for idx in range(1, 26):
        sender = alice if idx % 2 == 1 else bob
        payload = {"body": f"anchor-thread-reply-{idx:02d} body text", "threadRootId": anchor_reply_bottom["id"]}
        if idx == 25 and thread_reply_target is not None:
            payload["replyToId"] = thread_reply_target["id"]
        posted = sender.request("POST", f"/api/channels/{said}/messages", payload)
        if idx == 2:
            thread_reply_target = posted
        if idx == 25:
            thread_reply_last = posted

    return {
        "bob": bob,
        "channel_id": gid,
        "media_scroll_id": msid,
        "media_scroll_last_id": media_scroll_last["id"],
        "scroll_anchor_id": said,
        "anchor_target_id": anchor_target["id"],
        "anchor_reply_bottom_id": anchor_reply_bottom["id"],
        "anchor_thread_target_id": thread_reply_target["id"],
        "anchor_thread_last_id": thread_reply_last["id"],
        "wide_url": wide_url,
        "tall_url": tall_url,
        "portrait_url": portrait_url,
        "video_url": video_url,
        "dense_id": dense_msg["id"],
        "wall_id": wall_msg["id"],
        "media_id": media_msg["id"],
        "portrait_id": portrait_msg["id"],
        "tall_root_id": tall_root["id"],
        "reply_target_id": reply_target["id"],
        "adjacent_reply_id": adjacent_reply["id"],
        "intervening_msg_id": intervening_msg["id"],
        "quoted_reply_id": quoted_reply["id"],
        "alice_reply_id": alice_reply["id"],
        "reaction_count": len(reactions),
    }


def assert_no_horizontal_overflow(browser, label):
    metrics = browser.eval_json(
        "return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, bsw: document.body.scrollWidth };"
    )
    if metrics["sw"] > metrics["iw"]:
        raise AssertionError(f"{label}: horizontal overflow scrollWidth={metrics['sw']} > innerWidth={metrics['iw']}")
    return f"{metrics['sw']}/{metrics['iw']}px"


def run_suite(browser, base_url, world, out_dir, runner):
    out_dir.mkdir(parents=True, exist_ok=True)

    def shot(name):
        path = out_dir / name
        browser.run("screenshot", str(path))
        return path

    def set_viewport(w, h):
        browser.run("set", "viewport", str(w), str(h))
        time.sleep(0.2)

    def login_and_load():
        browser.run("open", base_url)
        set_viewport(1280, 800)
        browser.wait_for(
            'return !!document.querySelector(\'input[name="username"], input[placeholder*="username" i], input[type="text"]\');',
            label="login form",
        )
        browser.eval_json(
            """
            const inputs = [...document.querySelectorAll('input')];
            const user = inputs.find(i => i.type === 'text' || /user/i.test(i.name + i.placeholder));
            const pass = inputs.find(i => i.type === 'password');
            const setVal = (el, v) => {
              const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
              d.set.call(el, v);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            setVal(user, 'alice');
            setVal(pass, 'password123');
            document.querySelector('button[type="submit"]').click();
            return true;
            """
        )
        browser.wait_for(
            f'return !!document.querySelector(\'[data-msg-id="{world["tall_root_id"]}"]\');',
            timeout=10.0,
            label="seeded general messages",
        )
        return f"loaded general with tall_root={world['tall_root_id']}"

    runner.check("login and initial load (1280x800)", login_and_load)

    def check_media_and_markdown():
        browser.wait_for(
            """
            const imgs = [...document.querySelectorAll('img')];
            const videos = [...document.querySelectorAll('video')];
            if (imgs.length < 4 || videos.length < 1) return false;
            return imgs.every(i => i.complete && i.naturalWidth > 0) && videos.every(v => v.readyState >= 1);
            """,
            timeout=10.0,
            label="all images and video metadata loaded",
        )
        info = browser.eval_json(
            f"""
            const dense = document.querySelector('[data-msg-id="{world["dense_id"]}"]');
            const wall = document.querySelector('[data-msg-id="{world["wall_id"]}"]');
            const codes = [...dense.querySelectorAll('code')].map(c => c.textContent);
            const inlineEmojis = dense.querySelectorAll('img.emoji-inline').length;
            const chips = wall.querySelectorAll('button.chip').length;
            const tableWrap = dense.querySelector('.md-table');
            const imgs = [...document.querySelectorAll('img')];
            const broken = imgs.filter(i => !i.complete || i.naturalWidth === 0).length;
            const videos = [...document.querySelectorAll('video')];
            const minReady = Math.min(...videos.map(v => v.readyState));
            return {{
              literalShipitInCode: codes.some(c => c.includes(':shipit:')),
              literalSmileInCode: codes.some(c => c.includes(':smile:')),
              inlineEmojis,
              chips,
              hasTableWrap: !!tableWrap,
              imgCount: imgs.length,
              broken,
              minReady,
            }};
            """
        )
        assert info["literalShipitInCode"] and info["literalSmileInCode"], f"shortcode mutated inside code: {info}"
        assert info["inlineEmojis"] >= 3, f"expected >=3 custom inline emojis: {info}"
        assert info["chips"] == world["reaction_count"], f"expected {world['reaction_count']} chips: {info}"
        assert info["hasTableWrap"], "missing .md-table wrapper"
        assert info["broken"] == 0, f"broken images: {info}"
        assert info["minReady"] >= 1, f"video metadata not loaded: {info}"
        ov = assert_no_horizontal_overflow(browser, "desktop channel")
        return f"imgs={info['imgCount']}, chips={info['chips']}, videoReady={info['minReady']}, overflow={ov}"

    runner.check("content fuzzing: GFM, shortcodes, 12 reactions, images & video", check_media_and_markdown)

    def check_media_collapse_expand():
        browser.eval_json(
            f"""
            const row = document.querySelector('[data-msg-id="{world["media_id"]}"]');
            const btn = row.querySelector('button[title="hide media"]');
            btn.click();
            return true;
            """
        )
        collapsed = browser.wait_for(
            f"""
            const row = document.querySelector('[data-msg-id="{world["media_id"]}"]');
            return row.querySelectorAll('img:not(.emoji-inline), video').length === 0 && !!row.querySelector('button[title="show media"]');
            """,
            label="media collapsed",
        )
        assert collapsed
        browser.eval_json(
            f"""
            const row = document.querySelector('[data-msg-id="{world["media_id"]}"]');
            row.querySelector('button[title="show media"]').click();
            return true;
            """
        )
        expanded = browser.wait_for(
            f"""
            const row = document.querySelector('[data-msg-id="{world["media_id"]}"]');
            const imgs = [...row.querySelectorAll('img:not(.emoji-inline)')];
            const vids = [...row.querySelectorAll('video')];
            return imgs.length === 2 && vids.length === 1 && imgs.every(i => i.complete && i.naturalWidth > 0);
            """,
            label="media expanded",
        )
        assert expanded
        return "collapse and expand verified"

    runner.check("media collapse and expand states", check_media_collapse_expand)

    def check_scroll_and_paging():
        pin_info = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            return {
              count: document.querySelectorAll('main [data-msg-id]').length,
              gap: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
            };
            """
        )
        initial_count = pin_info["count"]
        assert pin_info["gap"] <= 8, f"not pinned to bottom on initial load: {pin_info}"
        browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            scroller.scrollTop = 0;
            scroller.dispatchEvent(new Event('scroll'));
            return true;
            """
        )
        browser.wait_for(
            "return document.body.innerText.includes('history-001');",
            timeout=8.0,
            label="older history-001 loaded",
        )
        paged_count = browser.eval_json(
            "return document.querySelectorAll('main [data-msg-id]').length;"
        )
        assert paged_count > initial_count, f"expected paged_count > {initial_count}, got {paged_count}"
        browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            scroller.scrollTop = scroller.scrollHeight;
            scroller.dispatchEvent(new Event('scroll'));
            return true;
            """
        )
        time.sleep(0.15)
        return f"pinned gap={pin_info['gap']:.0f}px, messages {initial_count} -> {paged_count}"

    runner.check("50+ messages scroll pinning and history paging", check_scroll_and_paging)

    def check_reply_styling():
        browser.eval_json(
            f"""
            const q = document.querySelector('main [data-msg-id="{world["quoted_reply_id"]}"]');
            q.scrollIntoView({{ block: 'center' }});
            return true;
            """
        )
        time.sleep(0.15)
        info = browser.eval_json(
            f"""
            const normal = document.querySelector('main [data-msg-id="{world["intervening_msg_id"]}"]');
            const adj = document.querySelector('main [data-msg-id="{world["adjacent_reply_id"]}"]');
            const quo = document.querySelector('main [data-msg-id="{world["quoted_reply_id"]}"]');
            const normalBg = getComputedStyle(normal).backgroundColor;
            const adjBg = getComputedStyle(adj).backgroundColor;
            const quoBg = getComputedStyle(quo).backgroundColor;
            const adjInner = getComputedStyle(adj.firstElementChild);
            const quoInner = getComputedStyle(quo.firstElementChild);
            return {{
              adjAttr: adj.getAttribute('data-reply'),
              quoAttr: quo.getAttribute('data-reply'),
              adjRepeatsTarget: adj.innerText.includes('Unique target text for reply deduplication check #29'),
              quoShowsTarget: quo.innerText.includes('Unique target text for reply deduplication check #29'),
              adjHasArrow: !!adj.querySelector('button[aria-label^="reply to"] svg'),
              normalBg,
              adjBg,
              quoBg,
              adjMarginLeft: parseFloat(adjInner.marginLeft),
              adjBorderLeft: parseFloat(adjInner.borderLeftWidth),
              quoMarginLeft: parseFloat(quoInner.marginLeft),
              quoBorderLeft: parseFloat(quoInner.borderLeftWidth),
            }};
            """
        )
        assert info["adjAttr"] == "adjacent", f"#29 expected adjacent reply attr: {info}"
        assert info["quoAttr"] == "quoted", f"#29 expected quoted reply attr: {info}"
        assert not info["adjRepeatsTarget"], f"#29 adjacent reply repeated target text: {info}"
        assert info["quoShowsTarget"], f"#29 non-adjacent reply missing target quote: {info}"
        assert info["adjHasArrow"], f"#29 adjacent reply missing arrow indicator: {info}"
        assert info["adjBg"] != info["normalBg"] and info["quoBg"] != info["normalBg"], f"#29 reply background not differentiated: {info}"
        assert info["adjMarginLeft"] > 0 and info["adjBorderLeft"] > 0, f"#29 adjacent reply missing indent/border: {info}"
        assert info["quoMarginLeft"] > 0 and info["quoBorderLeft"] > 0, f"#29 quoted reply missing indent/border: {info}"
        shot("15-desktop-replies.png")
        browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            scroller.scrollTop = scroller.scrollHeight;
            scroller.dispatchEvent(new Event('scroll'));
            return true;
            """
        )
        time.sleep(0.1)
        return f"adjacent=deduped+arrow, quoted=snippet, indent={info['adjMarginLeft']:.0f}px border={info['adjBorderLeft']:.0f}px"

    runner.check("#29 adjacent reply deduplication and reply styling", check_reply_styling)

    def switch_channel(name, expected_msg_id):
        browser.eval_json(
            f"""
            const btn = [...document.querySelectorAll('nav button, aside button')].find(b =>
              b.textContent.trim() === {json.dumps(name)} ||
              [...b.querySelectorAll('span')].some(s => s.textContent.trim() === {json.dumps(name)})
            );
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            f'return !!document.querySelector(\'main [data-msg-id="{expected_msg_id}"]\');',
            timeout=10.0,
            label=f"channel {name} loaded",
        )
        browser.wait_for(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            const imgs = [...scroller.querySelectorAll('img:not(.emoji-inline)')];
            const vids = [...scroller.querySelectorAll('video')];
            return imgs.every(i => i.complete && i.naturalWidth > 0) && vids.every(v => v.readyState >= 1);
            """,
            timeout=10.0,
            label=f"channel {name} media loaded",
        )
        time.sleep(0.15)

    def check_channel_switch_scroll():
        switch_channel("media-scroll", world["media_scroll_last_id"])
        ms_pin = browser.eval_json(
            f"""
            const scroller = document.querySelector('main .overflow-y-auto');
            const last = scroller.querySelector('[data-msg-id="{world["media_scroll_last_id"]}"]');
            const sRect = scroller.getBoundingClientRect();
            const lRect = last.getBoundingClientRect();
            return {{
              dist: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
              lastBottomVisible: lRect.bottom <= sRect.bottom + 4,
              count: scroller.querySelectorAll('[data-msg-id]').length,
            }};
            """
        )
        assert ms_pin["dist"] <= 2, f"#23 media-scroll not pinned to bottom: {ms_pin}"
        assert ms_pin["lastBottomVisible"], f"#23 newest message bottom clipped: {ms_pin}"

        browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            scroller.scrollTop = 0;
            scroller.dispatchEvent(new Event('scroll'));
            return true;
            """
        )
        browser.wait_for(
            "return document.body.innerText.includes('scroll-history-001');",
            timeout=8.0,
            label="media-scroll older history loaded",
        )
        time.sleep(0.15)
        after_page = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            return {
              scrollTop: scroller.scrollTop,
              dist: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
              count: scroller.querySelectorAll('[data-msg-id]').length,
            };
            """
        )
        assert after_page["count"] > ms_pin["count"], f"#23 older messages not prepended: {after_page}"
        assert after_page["scrollTop"] > 100 and after_page["dist"] > 200, f"#23 pagination jumped position: {after_page}"

        switch_channel("general", world["tall_root_id"])
        gen_pin = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            return { dist: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop };
            """
        )
        assert gen_pin["dist"] <= 2, f"#23 switching back to general not pinned: {gen_pin}"

        switch_channel("media-scroll", world["media_scroll_last_id"])
        ms_pin2 = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            return { dist: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop };
            """
        )
        assert ms_pin2["dist"] <= 2, f"#23 switching back to media-scroll not pinned: {ms_pin2}"

        switch_channel("general", world["tall_root_id"])
        gen_pin2 = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            return { dist: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop };
            """
        )
        assert gen_pin2["dist"] <= 2, f"#23 final switch to general not pinned: {gen_pin2}"
        return f"media-scroll dist={ms_pin['dist']:.1f}px, paged scrollTop={after_page['scrollTop']:.0f}px, general dist={gen_pin2['dist']:.1f}px"

    runner.check("#23 channel switching scroll-to-bottom and history position preservation", check_channel_switch_scroll)

    def check_issue_36_scroll_stability():
        browser.eval_json(
            """
            const btn = [...document.querySelectorAll('nav button, aside button')].find(b =>
              b.textContent.trim() === 'scroll-anchor' ||
              [...b.querySelectorAll('span')].some(s => s.textContent.trim() === 'scroll-anchor')
            );
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            f'return !!document.querySelector(\'main [data-msg-id="{world["anchor_reply_bottom_id"]}"]\');',
            timeout=10.0,
            label="scroll-anchor loaded",
        )
        time.sleep(0.25)

        initial = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            return {
              dist: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
              overflowAnchor: getComputedStyle(scroller).overflowAnchor,
              scrollTop: scroller.scrollTop,
            };
            """
        )
        assert initial["dist"] <= 2, f"#36 scroll-anchor not pinned initially: {initial}"
        assert initial["overflowAnchor"] == "none", f"#36 expected overflow-anchor none when pinned: {initial}"

        gentle = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            const before = scroller.scrollTop;
            scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true, cancelable: true }));
            scroller.scrollTop = Math.max(0, before - 1);
            scroller.dispatchEvent(new Event('scroll'));
            return {
              before,
              after: scroller.scrollTop,
              overflowAnchor: getComputedStyle(scroller).overflowAnchor,
            };
            """
        )
        assert gentle["overflowAnchor"] == "auto", f"#36 overflow-anchor stayed none after gentle scroll up: {gentle}"
        world["bob"].request(
            "POST",
            f"/api/channels/{world['channel_id']}/messages",
            {"body": "unrelated channel message triggering unread re-render"},
        )
        browser.eval_json(
            f"""
            const row = document.querySelector('main [data-msg-id="{world["anchor_reply_bottom_id"]}"]');
            row.querySelector('button[aria-label="message actions"]').click();
            return true;
            """
        )
        time.sleep(0.2)
        after_rerender = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            const maxScroll = scroller.scrollHeight - scroller.clientHeight;
            return {
              scrollTop: scroller.scrollTop,
              maxScroll,
              overflowAnchor: getComputedStyle(scroller).overflowAnchor,
            };
            """
        )
        browser.run("press", "Escape")
        assert abs(after_rerender["scrollTop"] - gentle["after"]) <= 0.5, (
            f"#36 gentle upward scroll snapped back on re-render: gentle={gentle}, after={after_rerender}"
        )
        assert after_rerender["overflowAnchor"] == "auto", f"#36 overflow-anchor flipped back to none: {after_rerender}"

        browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            scroller.scrollTop = scroller.scrollHeight;
            scroller.dispatchEvent(new Event('scroll'));
            return true;
            """
        )
        time.sleep(0.1)
        restuck = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            return {
              dist: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
              overflowAnchor: getComputedStyle(scroller).overflowAnchor,
            };
            """
        )
        assert restuck["dist"] <= 2 and restuck["overflowAnchor"] == "none", f"#36 did not restick at bottom: {restuck}"

        browser.eval_json(
            f"""
            const row = document.querySelector('main [data-msg-id="{world["anchor_reply_bottom_id"]}"]');
            const btn = [...row.querySelectorAll('button')].find(b => b.textContent.includes('anchor-msg-080'));
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            f"""
            const scroller = document.querySelector('main .overflow-y-auto');
            const target = scroller.querySelector('[data-msg-id="{world["anchor_target_id"]}"]');
            if (!target) return false;
            const sRect = scroller.getBoundingClientRect();
            const tRect = target.getBoundingClientRect();
            const dist = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
            return dist > 150 && tRect.top >= sRect.top - 10 && tRect.bottom <= sRect.bottom + 10;
            """,
            timeout=5.0,
            label="reply jump reached target",
        )
        time.sleep(0.4)
        reply_jump = browser.eval_json(
            f"""
            const scroller = document.querySelector('main .overflow-y-auto');
            const target = scroller.querySelector('[data-msg-id="{world["anchor_target_id"]}"]');
            const sRect = scroller.getBoundingClientRect();
            const tRect = target.getBoundingClientRect();
            return {{
              dist: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
              inView: tRect.top >= sRect.top - 10 && tRect.bottom <= sRect.bottom + 10,
              overflowAnchor: getComputedStyle(scroller).overflowAnchor,
            }};
            """
        )
        assert reply_jump["inView"] and reply_jump["dist"] > 150, f"#36 reply jump snapped back: {reply_jump}"

        browser.eval_json(
            f"""
            const row = document.querySelector('main [data-msg-id="{world["anchor_reply_bottom_id"]}"]');
            const btn = [...row.querySelectorAll('button')].find(b => b.textContent.includes('replies'));
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            f'return !!document.querySelector(\'aside[aria-label="thread"] [data-msg-id="{world["anchor_thread_last_id"]}"]\');',
            timeout=8.0,
            label="anchor thread replies loaded",
        )
        time.sleep(0.15)
        browser.eval_json(
            f"""
            const aside = document.querySelector('aside[aria-label="thread"]');
            const row = aside.querySelector('[data-msg-id="{world["anchor_thread_last_id"]}"]');
            const btn = [...row.querySelectorAll('button')].find(b => b.textContent.includes('anchor-thread-reply-02'));
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            f"""
            const aside = document.querySelector('aside[aria-label="thread"]');
            const scroller = aside.querySelector('.min-h-0.flex-1.overflow-y-auto');
            const target = scroller.querySelector('[data-msg-id="{world["anchor_thread_target_id"]}"]');
            if (!target) return false;
            const sRect = scroller.getBoundingClientRect();
            const tRect = target.getBoundingClientRect();
            const dist = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
            return dist > 80 && tRect.top >= sRect.top - 10 && tRect.bottom <= sRect.bottom + 10;
            """,
            timeout=5.0,
            label="thread reply jump reached target",
        )
        browser.eval_json(
            """
            document.querySelector('aside[aria-label="thread"] button[aria-label="close thread"]').click();
            return true;
            """
        )

        switch_channel("general", world["tall_root_id"])
        browser.eval_json(
            """
            const origFetch = window.fetch.bind(window);
            window.__origFetch36 = origFetch;
            window.fetch = async (input, init) => {
              const url = typeof input === 'string' ? input : input.url;
              if (url.includes('/messages?before=')) {
                await new Promise(r => setTimeout(r, 350));
              }
              return origFetch(input, init);
            };
            const btn = [...document.querySelectorAll('nav button, aside button')].find(b =>
              b.textContent.trim() === 'scroll-anchor' ||
              [...b.querySelectorAll('span')].some(s => s.textContent.trim() === 'scroll-anchor')
            );
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            f'return !!document.querySelector(\'main [data-msg-id="{world["anchor_reply_bottom_id"]}"]\');',
            timeout=10.0,
            label="scroll-anchor reloaded",
        )
        time.sleep(0.2)

        before_page = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            scroller.scrollTop = 320;
            scroller.dispatchEvent(new Event('scroll'));
            const sRect = scroller.getBoundingClientRect();
            const rows = [...scroller.querySelectorAll('[data-msg-id]')];
            const vis = rows.find(r => r.getBoundingClientRect().top >= sRect.top);
            const anchorId = vis.getAttribute('data-msg-id');
            const yAt320 = vis.getBoundingClientRect().top - sRect.top;
            scroller.scrollTop = 140;
            scroller.dispatchEvent(new Event('scroll'));
            const rows2 = [...scroller.querySelectorAll('[data-msg-id]')];
            const vis2 = rows2.find(r => r.getBoundingClientRect().top >= sRect.top);
            return {
              anchorId: vis2.getAttribute('data-msg-id'),
              yBefore: vis2.getBoundingClientRect().top - sRect.top,
              yAt320,
              prevId: anchorId,
            };
            """
        )
        browser.wait_for(
            "return document.body.innerText.includes('loading older messages…');",
            timeout=3.0,
            label="loading older banner mounted",
        )
        during_loading = browser.eval_json(
            f"""
            const scroller = document.querySelector('main .overflow-y-auto');
            const sRect = scroller.getBoundingClientRect();
            const row = scroller.querySelector('[data-msg-id="{before_page["anchorId"]}"]');
            return {{
              yLoading: row.getBoundingClientRect().top - sRect.top,
              scrollTop: scroller.scrollTop,
            }};
            """
        )
        browser.wait_for(
            "return document.body.innerText.includes('anchor-msg-001');",
            timeout=8.0,
            label="scroll-anchor older page loaded",
        )
        time.sleep(0.15)
        after_older = browser.eval_json(
            f"""
            if (window.__origFetch36) {{
              window.fetch = window.__origFetch36;
              delete window.__origFetch36;
            }}
            const scroller = document.querySelector('main .overflow-y-auto');
            const sRect = scroller.getBoundingClientRect();
            const row = scroller.querySelector('[data-msg-id="{before_page["anchorId"]}"]');
            return {{
              yAfter: row.getBoundingClientRect().top - sRect.top,
              scrollTop: scroller.scrollTop,
            }};
            """
        )
        banner_delta = abs(during_loading["yLoading"] - before_page["yBefore"])
        page_delta = abs(after_older["yAfter"] - before_page["yBefore"])
        assert banner_delta <= 1.5, f"#36 loading banner hopped content by {banner_delta}px: before={before_page}, loading={during_loading}"
        assert page_delta <= 1.5, f"#36 older page load shifted content by {page_delta}px: before={before_page}, after={after_older}"

        media_before = browser.eval_json(
            f"""
            const scroller = document.querySelector('main .overflow-y-auto');
            const sRect = scroller.getBoundingClientRect();
            const row = scroller.querySelector('[data-msg-id="{before_page["anchorId"]}"]');
            const yBefore = row.getBoundingClientRect().top - sRect.top;
            const prevRow = row.previousElementSibling;
            const spacer = document.createElement('div');
            spacer.id = 'qa-media-spacer-36';
            spacer.style.height = '220px';
            prevRow.appendChild(spacer);
            prevRow.dispatchEvent(new Event('load', {{ bubbles: false }}));
            return {{ yBefore }};
            """
        )
        time.sleep(0.15)
        media_after = browser.eval_json(
            f"""
            const scroller = document.querySelector('main .overflow-y-auto');
            const sRect = scroller.getBoundingClientRect();
            const row = scroller.querySelector('[data-msg-id="{before_page["anchorId"]}"]');
            const yAfter = row.getBoundingClientRect().top - sRect.top;
            document.getElementById('qa-media-spacer-36')?.remove();
            return {{ yAfter }};
            """
        )
        media_delta = abs(media_after["yAfter"] - media_before["yBefore"])
        assert media_delta <= 1.5, f"#36 media growth above anchor shifted viewport: before={media_before}, after={media_after}"

        switch_channel("general", world["tall_root_id"])
        gen_back = browser.eval_json(
            """
            const scroller = document.querySelector('main .overflow-y-auto');
            return { dist: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop };
            """
        )
        assert gen_back["dist"] <= 2, f"#36 returning to general not pinned: {gen_back}"
        return (
            f"gentle=unstuck(auto), replyJump+threadJump=ok, "
            f"bannerDelta={banner_delta:.1f}px, pageDelta={page_delta:.1f}px, mediaDelta={media_delta:.1f}px"
        )

    runner.check("#36 scroll anchoring, gentle unstick, reply jumps, and banner stability", check_issue_36_scroll_stability)

    def check_portrait_lightbox_desktop():
        browser.eval_json(
            f"""
            const row = document.querySelector('main [data-msg-id="{world["portrait_id"]}"]');
            row.scrollIntoView({{ block: 'center' }});
            row.querySelector('button[aria-label="zoom huge-portrait.png"]').click();
            return true;
            """
        )
        browser.wait_for(
            """
            const img = document.querySelector('img.lightbox-img');
            return !!img && img.complete && img.naturalWidth === 1000 && img.naturalHeight === 2400;
            """,
            label="portrait lightbox image loaded",
        )
        time.sleep(0.15)
        fit = browser.eval_json(
            """
            const img = document.querySelector('img.lightbox-img');
            const bar = document.querySelector('[role="toolbar"][aria-label="image zoom controls"]');
            const r = img.getBoundingClientRect();
            const b = bar.getBoundingClientRect();
            return {
              left: r.left,
              top: r.top,
              right: r.right,
              bottom: r.bottom,
              width: r.width,
              height: r.height,
              barTop: b.top,
              barRight: b.right,
              iw: window.innerWidth,
              ih: window.innerHeight,
              sw: document.documentElement.scrollWidth,
              sh: document.documentElement.scrollHeight,
            };
            """
        )
        assert fit["left"] >= 0 and fit["top"] >= 0 and fit["right"] <= fit["iw"] and fit["bottom"] <= fit["ih"], f"#26 portrait overflows viewport: {fit}"
        assert fit["barTop"] >= 0 and fit["barRight"] <= fit["iw"], f"#26 toolbar out of bounds: {fit}"
        assert fit["sw"] <= fit["iw"] and fit["sh"] <= fit["ih"], f"#26 document overflow while lightbox open: {fit}"
        shot("10-desktop-lightbox-portrait-fit.png")

        browser.eval_json(
            """
            const btn = document.querySelector('button[aria-label="zoom in"]');
            btn.click();
            btn.click();
            return true;
            """
        )
        time.sleep(0.15)
        zoomed = browser.eval_json(
            """
            const reset = document.querySelector('button[aria-label="reset zoom"]');
            const img = document.querySelector('img.lightbox-img');
            const r = img.getBoundingClientRect();
            return {
              label: reset.textContent.trim(),
              transform: img.style.transform,
              cx: Math.round(r.left + r.width / 2),
              cy: Math.round(r.top + r.height / 2),
            };
            """
        )
        assert zoomed["label"] == "200%", f"#26 expected 200% zoom label: {zoomed}"
        assert "scale(2)" in zoomed["transform"], f"#26 expected scale(2): {zoomed}"

        browser.run("mouse", "move", str(zoomed["cx"]), str(zoomed["cy"]))
        browser.run("mouse", "down")
        browser.run("mouse", "move", str(zoomed["cx"] + 60), str(zoomed["cy"] + 90))
        browser.run("mouse", "up")
        time.sleep(0.15)
        panned = browser.eval_json(
            """
            const img = document.querySelector('img.lightbox-img');
            const m = /translate3d\\(([^,]+)px,\\s*([^,]+)px/.exec(img.style.transform || '');
            return {
              transform: img.style.transform,
              tx: m ? parseFloat(m[1]) : 0,
              ty: m ? parseFloat(m[2]) : 0,
            };
            """
        )
        assert abs(panned["tx"]) > 10 or abs(panned["ty"]) > 10, f"#26 drag-pan did not translate image: {panned}"
        shot("11-desktop-lightbox-zoom-pan.png")

        browser.eval_json('document.querySelector(\'button[aria-label="reset zoom"]\').click(); return true;')
        time.sleep(0.15)
        reset_info = browser.eval_json(
            """
            const reset = document.querySelector('button[aria-label="reset zoom"]');
            const img = document.querySelector('img.lightbox-img');
            return { label: reset.textContent.trim(), transform: img.style.transform };
            """
        )
        assert reset_info["label"] == "100%", f"#26 reset did not return to 100%: {reset_info}"
        assert "translate3d(0px, 0px, 0px) scale(1)" in reset_info["transform"] or "translate3d(0px, 0px, 0) scale(1)" in reset_info["transform"], f"#26 reset transform mismatch: {reset_info}"

        browser.run("press", "=")
        time.sleep(0.08)
        assert browser.eval_json('return document.querySelector(\'button[aria-label="reset zoom"]\').textContent.trim();') == "150%"
        browser.run("press", "0")
        time.sleep(0.08)
        assert browser.eval_json('return document.querySelector(\'button[aria-label="reset zoom"]\').textContent.trim();') == "100%"

        browser.run("press", "Escape")
        time.sleep(0.12)
        assert browser.eval_json('return !document.querySelector("img.lightbox-img");'), "#26 Escape did not close lightbox"
        return f"fit={fit['width']:.0f}x{fit['height']:.0f} in {fit['iw']}x{fit['ih']}, pan=({panned['tx']:.0f},{panned['ty']:.0f})px"

    runner.check("#26 large portrait lightbox fit, zoom, pan, reset, and Escape (1280x800)", check_portrait_lightbox_desktop)

    def check_drag_drop_and_upload_progress():
        before_h = browser.eval_json(
            'return document.querySelector("main form").getBoundingClientRect().height;'
        )
        browser.eval_json(
            """
            const form = document.querySelector('main form');
            const dt = new DataTransfer();
            dt.items.add(new File(['abc'], 'drop-sample.png', { type: 'image/png' }));
            form.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
            form.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
            return true;
            """
        )
        drag_state = browser.wait_for(
            """
            const form = document.querySelector('main form');
            const hasDashed = form.className.includes('border-dashed');
            const cue = [...form.querySelectorAll('[role="status"]')].some(el => /drop to upload/i.test(el.textContent || ''));
            return hasDashed && cue ? { hasDashed, cue, h: form.getBoundingClientRect().height } : false;
            """,
            label="composer dashed drop indicator",
        )
        assert abs(drag_state["h"] - before_h) <= 1.5, f"#27 composer height shifted on drag: {before_h} -> {drag_state['h']}"
        shot("12-desktop-composer-dropzone.png")

        browser.eval_json(
            """
            const form = document.querySelector('main form');
            const dt = new DataTransfer();
            dt.items.add(new File(['abc'], 'drop-sample.png', { type: 'image/png' }));
            form.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, dataTransfer: dt, relatedTarget: null }));
            return true;
            """
        )
        browser.wait_for(
            """
            const form = document.querySelector('main form');
            return !form.className.includes('border-dashed') && !/drop to upload/i.test(form.textContent || '');
            """,
            label="composer drop indicator cleared",
        )

        browser.eval_json(
            """
            window.__uploadLog = [];
            const main = document.querySelector('main');
            const record = () => {
              const bar = main.querySelector('[role="progressbar"][aria-label="upload progress"]');
              if (bar) {
                window.__uploadLog.push({
                  now: Number(bar.getAttribute('aria-valuenow')),
                  text: bar.parentElement?.textContent?.trim() || '',
                });
              }
            };
            window.__uploadObs = new MutationObserver(record);
            window.__uploadObs.observe(main, { childList: true, subtree: true, attributes: true, characterData: true });
            return true;
            """
        )
        tmp_upload = out_dir / "_tmp_upload_progress.png"
        tmp_upload.write_bytes(make_png(900, 900, (70, 140, 210), (110, 175, 235), compress_level=0))
        try:
            browser.run("upload", 'main input[type="file"]', str(tmp_upload))
            browser.wait_for(
                'return (document.querySelector("main textarea")?.value || "").includes("![_tmp_upload_progress.png](/api/media/");',
                timeout=12.0,
                label="uploaded markdown inserted into composer",
            )
            browser.wait_for(
                'return !document.querySelector(\'main [role="progressbar"][aria-label="upload progress"]\');',
                timeout=5.0,
                label="upload progress cleared after finish",
            )
        finally:
            tmp_upload.unlink(missing_ok=True)

        upload_log = browser.eval_json(
            """
            window.__uploadObs?.disconnect();
            const ta = document.querySelector('main textarea');
            const inserted = ta.value;
            const d = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
            d.set.call(ta, '');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            return { log: window.__uploadLog || [], inserted };
            """
        )
        assert len(upload_log["log"]) >= 1, f"#27 upload progress bar was never rendered: {upload_log}"
        assert any("uploading _tmp_upload_progress.png" in entry["text"] for entry in upload_log["log"]), f"#27 missing uploading label: {upload_log}"
        return f"dropzone verified (h={before_h:.0f}px), progress events={len(upload_log['log'])}"

    runner.check("#27 drag-and-drop indicator and live upload progress", check_drag_drop_and_upload_progress)

    def check_pins_panel():
        browser.eval_json(
            'document.querySelector(\'button[aria-label="show pinned messages"]\').click(); return true;'
        )
        browser.wait_for(
            'return !!document.querySelector(\'button[aria-label="close pinned messages"]\');',
            label="pins panel open",
        )
        time.sleep(0.2)
        ov = assert_no_horizontal_overflow(browser, "desktop pins panel")
        shot("01-desktop-pins.png")
        browser.eval_json(
            'document.querySelector(\'button[aria-label="close pinned messages"]\').click(); return true;'
        )
        browser.wait_for(
            'return !document.querySelector(\'button[aria-label="close pinned messages"]\');',
            label="pins panel closed",
        )
        return f"pins panel verified, overflow={ov}"

    runner.check("pinned messages panel with wide table and media", check_pins_panel)

    def open_tall_thread():
        browser.eval_json(
            f"""
            const row = document.querySelector('main [data-msg-id="{world["tall_root_id"]}"]');
            row.scrollIntoView({{ block: 'center' }});
            const btn = [...row.querySelectorAll('button')].find(b => /replies|reply/i.test(b.textContent || ''));
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            'return !!document.querySelector(\'aside[aria-label="thread"]\');',
            label="thread pane open",
        )
        time.sleep(0.25)

    def check_tall_thread_desktop():
        open_tall_thread()
        metrics = browser.eval_json(
            f"""
            const aside = document.querySelector('aside[aria-label="thread"]');
            const root = aside.querySelector('[data-msg-id="{world["tall_root_id"]}"]');
            const list = aside.querySelector('.overflow-y-auto.overscroll-contain');
            const tableWrap = root.querySelector('.md-table');
            return {{
              asideH: aside.getBoundingClientRect().height,
              rootH: root.getBoundingClientRect().height,
              rootScrollH: root.scrollHeight,
              rootClientH: root.clientHeight,
              listH: list ? list.getBoundingClientRect().height : 0,
              tableSW: tableWrap ? tableWrap.scrollWidth : 0,
              tableCW: tableWrap ? tableWrap.clientWidth : 0,
              replyVisible: aside.innerText.includes('thread-reply-6'),
            }};
            """
        )
        assert metrics["rootScrollH"] > metrics["rootClientH"], f"tall root not scrollable: {metrics}"
        assert metrics["listH"] >= 160, f"thread replies area too small: {metrics}"
        assert metrics["tableSW"] > metrics["tableCW"], f"wide table in ThreadPane should scroll: {metrics}"
        assert metrics["replyVisible"], f"thread reply not visible: {metrics}"
        ov = assert_no_horizontal_overflow(browser, "desktop tall thread")
        shot("02-desktop-thread-tall-root.png")
        return f"root={metrics['rootH']:.0f}px (scroll={metrics['rootScrollH']}px), replies={metrics['listH']:.0f}px, table={metrics['tableSW']}/{metrics['tableCW']}px, overflow={ov}"

    runner.check("#22 tall thread root cap and wide table scroll in ThreadPane (1280x800)", check_tall_thread_desktop)

    def check_thread_escape_and_emoji_height():
        browser.eval_json(
            f"""
            const aside = document.querySelector('aside[aria-label="thread"]');
            const reply = aside.querySelector('[data-msg-id="{world["alice_reply_id"]}"]');
            reply.querySelector('button[aria-label="message actions"]').click();
            return true;
            """
        )
        browser.wait_for(
            'return !!document.querySelector(\'[aria-label="message actions"][role="toolbar"], [aria-label="message actions"]\');',
            label="message actions open",
        )
        browser.eval_json(
            'document.querySelector(\'button[aria-label="more reactions"]\').click(); return true;'
        )
        browser.wait_for(
            'return !!document.querySelector(\'input[aria-label="search emojis"]\');',
            label="nested emoji picker open",
        )

        heights = {}
        def measure_picker():
            return browser.eval_json(
                'return document.querySelector(\'[role="dialog"][aria-label="emoji picker"]\').getBoundingClientRect().height;'
            )

        dialog_count = browser.eval_json('return document.querySelectorAll(\'[role="dialog"]\').length;')
        assert dialog_count == 1, f"expected single morphed popover dialog, got {dialog_count}"
        has_back = browser.eval_json('return !!document.querySelector(\'button[aria-label="back to message actions"]\');')
        assert has_back, "morphed message actions emoji picker missing back button"

        heights["all"] = measure_picker()
        shot("03-desktop-morphed-actions-picker.png")
        for cat in ("custom", "faces"):
            browser.eval_json(
                f"""
                const btns = [...document.querySelectorAll('[aria-label="emoji categories"] button')];
                const b = btns.find(x => x.textContent.trim() === '{cat}');
                if (b) b.click();
                return !!b;
                """
            )
            time.sleep(0.08)
            heights[cat] = measure_picker()
        for qname, qval in (("search", "smile"), ("empty", "zzzzzz")):
            browser.eval_json(
                f"""
                const inp = document.querySelector('input[aria-label="search emojis"]');
                const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
                d.set.call(inp, '{qval}');
                inp.dispatchEvent(new Event('input', {{ bubbles: true }}));
                return true;
                """
            )
            time.sleep(0.08)
            heights[qname] = measure_picker()

        hvals = list(heights.values())
        assert max(hvals) - min(hvals) <= 1.0, f"#25 emoji picker height jumped: {heights}"

        browser.run("press", "Escape")
        time.sleep(0.12)
        after_esc1 = browser.eval_json(
            """
            return {
              pickerOpen: !!document.querySelector('input[aria-label="search emojis"]'),
              actionsOpen: !!document.querySelector('button[aria-label="close message actions"]'),
              threadOpen: !!document.querySelector('aside[aria-label="thread"]'),
              focusedLabel: document.activeElement?.getAttribute('aria-label') || '',
            };
            """
        )
        assert not after_esc1["pickerOpen"], f"nested EmojiPicker stayed open: {after_esc1}"
        assert after_esc1["actionsOpen"], f"MessageActions closed on nested Escape: {after_esc1}"
        assert after_esc1["threadOpen"], f"ThreadPane closed on nested EmojiPicker Escape: {after_esc1}"
        assert after_esc1["focusedLabel"] == "more reactions", f"finalFocus did not return to more reactions: {after_esc1}"

        browser.run("press", "Escape")
        time.sleep(0.12)
        after_esc2 = browser.eval_json(
            """
            return {
              actionsOpen: !!document.querySelector('button[aria-label="close message actions"]'),
              threadOpen: !!document.querySelector('aside[aria-label="thread"]'),
            };
            """
        )
        assert not after_esc2["actionsOpen"], f"MessageActions stayed open: {after_esc2}"
        assert after_esc2["threadOpen"], f"ThreadPane closed on MessageActions Escape: {after_esc2}"

        browser.eval_json(
            'document.querySelector(\'aside[aria-label="thread"] button[aria-label="emoji picker"]\').click(); return true;'
        )
        browser.wait_for(
            'return !!document.querySelector(\'input[aria-label="search emojis"]\');',
            label="composer emoji picker open",
        )
        browser.run("press", "Escape")
        time.sleep(0.12)
        assert browser.eval_json(
            'return !document.querySelector(\'input[aria-label="search emojis"]\') && !!document.querySelector(\'aside[aria-label="thread"]\');'
        ), "ThreadPane closed on Composer EmojiPicker Escape"

        browser.eval_json(
            'document.querySelector(\'aside[aria-label="thread"] button[aria-label^="zoom "]\').click(); return true;'
        )
        browser.wait_for(
            'return !!document.querySelector(\'button[aria-label="close image preview"]\');',
            label="lightbox open",
        )
        browser.run("press", "Escape")
        time.sleep(0.12)
        assert browser.eval_json(
            'return !document.querySelector(\'button[aria-label="close image preview"]\') && !!document.querySelector(\'aside[aria-label="thread"]\');'
        ), "ThreadPane closed on lightbox Dialog Escape"

        ta_base = browser.eval_json(
            """
            const ta = document.querySelector('aside[aria-label="thread"] textarea');
            ta.focus();
            const r = ta.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom };
            """
        )
        browser.run("keyboard", "type", ":sm")
        browser.wait_for(
            'return document.querySelectorAll(\'aside[aria-label="thread"] form [role="listbox"] [role="option"]\').length > 0;',
            label="docked autocomplete strip open",
        )
        tm_info = browser.eval_json(
            """
            const aside = document.querySelector('aside[aria-label="thread"]');
            const ta = aside.querySelector('textarea');
            const tr = ta.getBoundingClientRect();
            const lb = aside.querySelector('form [role="listbox"]');
            const opts = lb ? lb.querySelectorAll('[role="option"]').length : 0;
            return { count: opts, pos: lb ? getComputedStyle(lb).position : '', top: tr.top, bottom: tr.bottom };
            """
        )
        tm_count = tm_info["count"]
        assert 1 <= tm_count <= 64, f"expected 1..64 docked autocomplete options, got {tm_info}"
        assert tm_info["pos"] != "fixed", f"expected docked strip not fixed overlay: {tm_info}"
        assert abs(tm_info["top"] - ta_base["top"]) <= 0.5 and abs(tm_info["bottom"] - ta_base["bottom"]) <= 0.5, (
            f"thread composer textarea moved when docked strip opened: base={ta_base} cur={tm_info}"
        )
        for _ in range(tm_count + 1):
            browser.run("press", "ArrowDown")
        time.sleep(0.08)
        highlighted = browser.eval_json(
            """
            const lb = document.querySelector('aside[aria-label="thread"] form [role="listbox"]');
            const lr = lb.getBoundingClientRect();
            const opts = [...lb.querySelectorAll('[role="option"]')];
            const hi = opts.find(o => o.hasAttribute('data-highlighted'));
            const pr = hi ? hi.getBoundingClientRect() : null;
            return {
              count: opts.length,
              idx: opts.indexOf(hi),
              text: hi ? hi.textContent.trim() : '',
              inView: !!pr && pr.left >= lr.left - 1.5 && pr.right <= lr.right + 1.5,
            };
            """
        )
        assert highlighted["idx"] == 1 and highlighted["inView"], f"docked strip ArrowDown wrap/scroll desync: {highlighted}"

        browser.run("press", "Escape")
        time.sleep(0.12)
        assert browser.eval_json(
            'return document.querySelectorAll(\'[role="listbox"] [role="option"]\').length === 0 && !!document.querySelector(\'aside[aria-label="thread"]\');'
        ), "ThreadPane closed on docked strip Escape"

        browser.eval_json(
            """
            const ta = document.querySelector('aside[aria-label="thread"] textarea');
            const d = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
            d.set.call(ta, '');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            ta.focus();
            return true;
            """
        )
        browser.run("keyboard", "type", ":sm")
        browser.wait_for(
            'return document.querySelectorAll(\'aside[aria-label="thread"] form [role="listbox"] [role="option"]\').length > 0;',
            label="docked strip reopened",
        )
        browser.run("press", "Tab")
        browser.run("press", "Tab")
        browser.run("press", "Shift+Tab")
        chosen_visible = browser.eval_json(
            """
            const hi = document.querySelector('[role="listbox"] [role="option"][data-highlighted]');
            return hi ? hi.textContent.trim() : '';
            """
        )
        browser.run("press", "Enter")
        time.sleep(0.1)
        ta_val = browser.eval_json(
            'return document.querySelector(\'aside[aria-label="thread"] textarea\').value;'
        )
        assert ta_val.strip() and not ta_val.strip().startswith(":sm"), f"docked strip Enter did not insert visible item ({chosen_visible}): {ta_val!r}"
        browser.eval_json(
            """
            const ta = document.querySelector('aside[aria-label="thread"] textarea');
            const d = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
            d.set.call(ta, '');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
            """
        )

        browser.eval_json(
            f"""
            const aside = document.querySelector('aside[aria-label="thread"]');
            const reply = aside.querySelector('[data-msg-id="{world["alice_reply_id"]}"]');
            reply.querySelector('button[aria-label="message actions"]').click();
            return true;
            """
        )
        browser.wait_for(
            'return !![...document.querySelectorAll("button")].find(b => b.textContent.trim() === "edit");',
            label="edit button visible",
        )
        browser.eval_json(
            '[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "edit").click(); return true;'
        )
        browser.wait_for(
            f'return !!document.querySelector(\'aside[aria-label="thread"] [data-msg-id="{world["alice_reply_id"]}"] textarea\');',
            label="inline edit textarea open",
        )
        browser.run("press", "Escape")
        time.sleep(0.12)
        assert browser.eval_json(
            f'return !document.querySelector(\'aside[aria-label="thread"] [data-msg-id="{world["alice_reply_id"]}"] textarea\') && !!document.querySelector(\'aside[aria-label="thread"]\');'
        ), "ThreadPane closed on inline edit Escape"

        browser.eval_json(
            f"""
            const aside = document.querySelector('aside[aria-label="thread"]');
            const reply = aside.querySelector('[data-msg-id="{world["alice_reply_id"]}"]');
            reply.querySelector('button[aria-label="message actions"]').click();
            return true;
            """
        )
        browser.wait_for(
            'return !![...document.querySelectorAll("button")].find(b => b.textContent.trim() === "reply");',
            label="reply button visible",
        )
        browser.eval_json(
            '[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "reply").click(); return true;'
        )
        browser.wait_for(
            'return !!document.querySelector(\'aside[aria-label="thread"] button[aria-label="cancel reply"]\');',
            label="reply banner open in thread",
        )
        browser.run("press", "Escape")
        time.sleep(0.12)
        assert browser.eval_json(
            'return !document.querySelector(\'aside[aria-label="thread"] button[aria-label="cancel reply"]\') && !!document.querySelector(\'aside[aria-label="thread"]\');'
        ), "ThreadPane closed on reply banner Escape"

        browser.run("press", "Escape")
        time.sleep(0.12)
        assert browser.eval_json(
            'return !document.querySelector(\'aside[aria-label="thread"]\');'
        ), "ThreadPane did not close on final Escape"

        return f"all 7 Escape layers + #25 height={heights['all']:.0f}px + TriggerMenu({tm_count} items, wrap->idx1, inserted {ta_val.strip()!r})"

    runner.check("Phase 1 #1/#2/#6 + #25: ThreadPane Escape stack, finalFocus, EmojiPicker height, TriggerMenu sync", check_thread_escape_and_emoji_height)

    def check_gif_picker_toggle():
        mock_body = json.dumps({"gifs": [{"url": world["wide_url"], "preview": world["wide_url"]}]})
        browser.run("network", "route", "**/api/gifs*", "--body", mock_body)
        try:
            browser.eval_json(
                'document.querySelector(\'main button[aria-label="gif picker"]\').click(); return true;'
            )
            browser.wait_for(
                'return !!document.querySelector(\'input[aria-label="search gifs"]\');',
                label="gif picker open",
            )
            browser.eval_json(
                'document.querySelector(\'main button[aria-label="gif picker"]\').click(); return true;'
            )
            time.sleep(0.3)
            still_open = browser.eval_json(
                'return !!document.querySelector(\'input[aria-label="search gifs"]\');'
            )
            assert not still_open, "GifPicker re-opened after clicking trigger while open"
            return "toggle open -> close stayed closed"
        finally:
            browser.run("network", "unroute", "**/api/gifs*", check=False)

    runner.check("Phase 1 #4: GifPicker toggle-close without re-opening", check_gif_picker_toggle)

    def check_alert_dialog():
        browser.eval_json(
            """
            const btn = [...document.querySelectorAll('nav button, aside button')].find(b => b.textContent.trim() === 'stress-delete');
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            'return !!document.querySelector(\'button[aria-label="channel actions"]\');',
            label="stress-delete channel active",
        )
        browser.eval_json(
            'document.querySelector(\'button[aria-label="channel actions"]\').click(); return true;'
        )
        browser.wait_for(
            'return !![...document.querySelectorAll(\'[role="menuitem"]\')].find(m => m.textContent.includes("delete channel"));',
            label="delete channel menuitem",
        )
        browser.eval_json(
            '[...document.querySelectorAll(\'[role="menuitem"]\')].find(m => m.textContent.includes("delete channel")).click(); return true;'
        )
        browser.wait_for(
            'return !!document.querySelector(\'[role="alertdialog"]\');',
            label="AlertDialog open",
        )
        browser.run("press", "Escape")
        time.sleep(0.12)
        assert browser.eval_json('return !document.querySelector(\'[role="alertdialog"]\');'), "AlertDialog did not close"
        browser.eval_json(
            """
            const btn = [...document.querySelectorAll('nav button, aside button')].find(b => b.textContent.trim() === 'general');
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            f'return !!document.querySelector(\'[data-msg-id="{world["tall_root_id"]}"]\');',
            label="back on general",
        )
        return "AlertDialog open + Escape dismiss verified"

    runner.check("AlertDialog confirm flow", check_alert_dialog)

    def open_settings():
        browser.eval_json(
            'document.querySelector(\'button[aria-label="settings"]\').click(); return true;'
        )
        browser.wait_for(
            'return !!(document.querySelector("header")?.textContent?.includes("settings"));',
            label="settings view",
        )

    def open_general():
        browser.wait_for(
            """
            return !![...document.querySelectorAll('nav button, aside button')].find(b => b.textContent.trim() === 'general');
            """,
            label="general sidebar button",
        )
        browser.eval_json(
            """
            const btn = [...document.querySelectorAll('nav button, aside button')].find(b => b.textContent.trim() === 'general');
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            f'return !!document.querySelector(\'[data-msg-id="{world["tall_root_id"]}"]\');',
            label="general view",
        )

    def select_field_option(field_label, option_label):
        browser.eval_json(
            f"""
            const labels = [...document.querySelectorAll('label')].filter(el => el.textContent?.trim() === {json.dumps(field_label)});
            const row = labels[0]?.parentElement;
            const trigger = row?.querySelector('button[aria-haspopup="listbox"]');
            trigger.click();
            return true;
            """
        )
        browser.wait_for(
            f"""
            const opts = [...document.querySelectorAll('[data-open] [role="option"]')];
            return opts.some(o => o.textContent.trim() === {json.dumps(option_label)});
            """,
            label=f"{field_label} option {option_label}",
        )
        browser.eval_json(
            f"""
            const opts = [...document.querySelectorAll('[data-open] [role="option"]')];
            opts.find(o => o.textContent.trim() === {json.dumps(option_label)}).click();
            return true;
            """
        )
        time.sleep(0.15)

    def select_palette_preset(label_text):
        select_field_option("palette", label_text)

    def pick_scheme(name):
        browser.eval_json(
            """
            const inp = document.querySelector('input[placeholder*="search schemes"]');
            inp.focus();
            const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            d.set.call(inp, '');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
            """
        )
        browser.wait_for(
            """
            const inp = document.querySelector('input[placeholder*="search schemes"]');
            const id = inp?.getAttribute('aria-controls');
            const list = id ? document.getElementById(id) : null;
            return !!list && list.querySelectorAll('[role="option"]').length > 100;
            """,
            label="all schemes loaded",
        )
        browser.eval_json(
            f"""
            const inp = document.querySelector('input[placeholder*="search schemes"]');
            const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            d.set.call(inp, {json.dumps(name)});
            inp.dispatchEvent(new Event('input', {{ bubbles: true }}));
            return true;
            """
        )
        browser.wait_for(
            f"""
            const inp = document.querySelector('input[placeholder*="search schemes"]');
            const list = document.getElementById(inp.getAttribute('aria-controls'));
            return !![...list.querySelectorAll('[role="option"]:not([hidden])')].find(o => o.textContent.trim() === {json.dumps(name)});
            """,
            label=f"scheme option {name}",
        )
        browser.eval_json(
            f"""
            const inp = document.querySelector('input[placeholder*="search schemes"]');
            const list = document.getElementById(inp.getAttribute('aria-controls'));
            [...list.querySelectorAll('[role="option"]:not([hidden])')].find(o => o.textContent.trim() === {json.dumps(name)}).click();
            return true;
            """
        )
        time.sleep(0.15)

    def check_scheme_picker_and_toast():
        open_settings()
        select_palette_preset("custom")
        browser.wait_for(
            'return !!document.querySelector(\'input[placeholder*="search schemes"]\');',
            label="SchemePicker input",
        )
        browser.eval_json(
            'document.querySelector(\'button[aria-label="show schemes"]\').click(); return true;'
        )
        browser.wait_for(
            """
            const inp = document.querySelector('input[placeholder*="search schemes"]');
            const id = inp?.getAttribute('aria-controls');
            const list = id ? document.getElementById(id) : null;
            return !!list && list.querySelectorAll('[role="option"]').length > 300;
            """,
            label="300+ schemes rendered",
        )
        gap_info = browser.eval_json(
            """
            const inp = document.querySelector('input[placeholder*="search schemes"]');
            const list = document.getElementById(inp.getAttribute('aria-controls'));
            const content = list.parentElement;
            const empty = content.querySelector('[role="status"]');
            const firstOpt = list.querySelector('[role="option"]');
            return {
              optionCount: list.querySelectorAll('[role="option"]').length,
              emptyHeight: empty ? empty.getBoundingClientRect().height : -1,
              emptyDisplay: empty ? getComputedStyle(empty).display : '',
              gapTop: firstOpt.getBoundingClientRect().top - content.getBoundingClientRect().top,
            };
            """
        )
        assert gap_info["optionCount"] > 300, f"expected all schemes rendered: {gap_info}"
        assert gap_info["emptyHeight"] == 0, f"ComboboxEmpty blank gap present: {gap_info}"
        shot("04-desktop-scheme-picker.png")

        browser.run("press", "ArrowUp")
        time.sleep(0.1)
        hi = browser.eval_json(
            """
            const inp = document.querySelector('input[placeholder*="search schemes"]');
            const list = document.getElementById(inp.getAttribute('aria-controls'));
            const el = list.querySelector('[role="option"][data-highlighted]');
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { text: el.textContent.trim(), height: r.height };
            """
        )
        assert hi and hi["height"] > 0, f"ArrowUp did not highlight a visible scheme: {hi}"
        browser.run("press", "Enter")
        time.sleep(0.15)
        applied = browser.eval_json(
            'return document.querySelector(\'input[placeholder*="search schemes"]\').value;'
        )
        assert applied == hi["text"], f"Enter applied {applied!r} instead of highlighted {hi['text']!r}"

        browser.eval_json(
            """
            const inp = document.querySelector('input[placeholder*="search schemes"]');
            inp.focus();
            const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            d.set.call(inp, 'zzzz_no_such_scheme');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
            """
        )
        empty_shown = browser.wait_for(
            """
            const empty = document.querySelector('[data-empty][role="status"]');
            return empty && empty.getBoundingClientRect().height > 0 && empty.textContent.includes('no matching schemes');
            """,
            label="ComboboxEmpty visible when no matches",
        )
        assert empty_shown
        browser.run("press", "Escape")
        time.sleep(0.1)

        browser.eval_json(
            """
            const inp = document.querySelector('input[aria-label="emoji shortcode"]');
            const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            d.set.call(inp, 'qatoast');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
            """
        )
        tmp_emoji = out_dir / "_tmp_emoji.png"
        tmp_emoji.write_bytes(make_png(32, 32, (90, 180, 90), (140, 220, 140)))
        try:
            browser.run("upload", 'input[aria-label="emoji image"]', str(tmp_emoji))
            browser.wait_for(
                'return !![...document.querySelectorAll("button")].find(b => b.textContent.trim() === "add" && !b.disabled);',
                label="add emoji button enabled",
            )
            browser.eval_json(
                '[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "add").click(); return true;'
            )
            toast_seen = browser.wait_for(
                'return document.body.innerText.includes("added :qatoast:");',
                label="active Toast shown",
            )
            assert toast_seen
        finally:
            tmp_emoji.unlink(missing_ok=True)

        return f"options={gap_info['optionCount']}, emptyH={gap_info['emptyHeight']}, ArrowUp->Enter={applied!r}, toast verified"

    runner.check("Phase 1 #3/#5 + Toast: SchemePicker sync, zero blank gap, empty state, active Toast", check_scheme_picker_and_toast)

    def check_palettes():
        pick_scheme("Catppuccin Latte")
        open_general()
        open_tall_thread()
        latte_ov = assert_no_horizontal_overflow(browser, "desktop Catppuccin Latte")
        shot("05-desktop-catppuccin-latte.png")

        open_settings()
        pick_scheme("Dracula")
        open_general()
        open_tall_thread()
        dracula_ov = assert_no_horizontal_overflow(browser, "desktop Dracula")
        shot("06-desktop-dracula.png")
        browser.eval_json(
            """
            const closeBtn = document.querySelector('.toast button');
            if (closeBtn) closeBtn.click();
            return true;
            """
        )
        time.sleep(0.15)

        open_settings()
        select_palette_preset("80s nicotine")
        browser.wait_for(
            'return !!document.querySelector(\'[aria-label="color mode"]\');',
            label="color mode segmented control",
        )
        browser.eval_json(
            '[...document.querySelectorAll(\'[aria-label="color mode"] button, [aria-label="color mode"] [role="radio"]\')].find(x => x.textContent.includes("light")).click(); return true;'
        )
        time.sleep(0.1)
        assert not browser.eval_json('return document.documentElement.classList.contains("dark");'), "light mode still dark"
        browser.eval_json(
            '[...document.querySelectorAll(\'[aria-label="color mode"] button, [aria-label="color mode"] [role="radio"]\')].find(x => x.textContent.includes("dark")).click(); return true;'
        )
        time.sleep(0.1)
        assert browser.eval_json('return document.documentElement.classList.contains("dark");'), "dark mode missing .dark"
        open_general()
        return f"Catppuccin Latte ({latte_ov}), Dracula ({dracula_ov}), built-in light + dark"

    runner.check("palette matrix: Catppuccin Latte, Dracula, built-in light & dark", check_palettes)

    def check_fonts():
        browser.eval_json(
            f"""
            const dense = document.querySelector('main [data-msg-id="{world["dense_id"]}"]');
            dense.scrollIntoView({{ block: 'center' }});
            return true;
            """
        )
        time.sleep(0.2)
        browser.wait_for(
            """
            const loaded = [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family);
            return loaded.some(f => /Figtree/i.test(f)) && loaded.some(f => /JetBrains Mono/i.test(f));
            """,
            timeout=10.0,
            label="Figtree and JetBrains Mono fonts loaded",
        )
        default_fonts = browser.eval_json(
            f"""
            const dense = document.querySelector('main [data-msg-id="{world["dense_id"]}"]');
            const prose = dense.querySelector('.md p');
            const heading = dense.querySelector('.md h3');
            const code = dense.querySelector('.md code');
            const pre = dense.querySelector('.md pre');
            const preCode = dense.querySelector('.md pre code');
            const ts = dense.querySelector('time');
            const header = document.querySelector('main header');
            const loaded = [...new Set([...document.fonts].filter(f => f.status === 'loaded').map(f => f.family))];
            const fontReqs = performance.getEntriesByType('resource')
              .map(r => r.name)
              .filter(u => /\\.woff2(?:\\?|$)/i.test(u));
            const externalFonts = fontReqs.filter(u => !u.startsWith(window.location.origin));
            return {{
              body: getComputedStyle(document.body).fontFamily,
              header: getComputedStyle(header).fontFamily,
              prose: getComputedStyle(prose).fontFamily,
              headingWeight: getComputedStyle(heading).fontWeight,
              code: getComputedStyle(code).fontFamily,
              pre: getComputedStyle(pre).fontFamily,
              preCode: getComputedStyle(preCode).fontFamily,
              time: getComputedStyle(ts).fontFamily,
              timeNumeric: getComputedStyle(ts).fontVariantNumeric,
              rootFontSize: getComputedStyle(document.documentElement).fontSize,
              loaded,
              fontReqCount: fontReqs.length,
              externalFonts,
            }};
            """
        )
        assert default_fonts["rootFontSize"] == "17px", f"default root fontSize not 17px: {default_fonts}"
        assert "Figtree" in default_fonts["body"], f"body font not Figtree: {default_fonts}"
        assert "Figtree" in default_fonts["header"], f"header font not Figtree: {default_fonts}"
        assert "Figtree" in default_fonts["prose"], f"message prose font not Figtree: {default_fonts}"
        assert int(default_fonts["headingWeight"]) >= 600, f"markdown heading not bold/semibold: {default_fonts}"
        assert "JetBrains Mono" in default_fonts["code"], f".md code not JetBrains Mono: {default_fonts}"
        assert "JetBrains Mono" in default_fonts["pre"], f".md pre not JetBrains Mono: {default_fonts}"
        assert "JetBrains Mono" in default_fonts["preCode"], f".md pre code not JetBrains Mono: {default_fonts}"
        assert "JetBrains Mono" in default_fonts["time"], f"<Time> not JetBrains Mono: {default_fonts}"
        assert "tabular-nums" in default_fonts["timeNumeric"], f"<Time> missing tabular-nums: {default_fonts}"
        assert default_fonts["fontReqCount"] >= 2, f"expected self-hosted woff2 font requests: {default_fonts}"
        assert not default_fonts["externalFonts"], f"external font requests forbidden: {default_fonts}"
        shot("16-desktop-fonts-dark.png")

        open_settings()
        browser.eval_json(
            '[...document.querySelectorAll(\'[aria-label="color mode"] button, [aria-label="color mode"] [role="radio"]\')].find(x => x.textContent.includes("light")).click(); return true;'
        )
        time.sleep(0.15)
        shot("17-desktop-settings-fonts.png")

        open_general()
        browser.eval_json(
            f"""
            const dense = document.querySelector('main [data-msg-id="{world["dense_id"]}"]');
            dense.scrollIntoView({{ block: 'center' }});
            return true;
            """
        )
        time.sleep(0.15)
        shot("18-desktop-fonts-light.png")

        open_settings()
        select_field_option("UI font", "JetBrains Mono")
        select_field_option("code font", "System mono")
        browser.eval_json(
            """
            const inc = document.querySelector('button[aria-label="increase text size"]');
            if (!inc) throw new Error('increase text size button not found');
            inc.click();
            inc.click();
            inc.click();
            return true;
            """
        )
        time.sleep(0.1)
        open_general()
        switched = browser.eval_json(
            f"""
            const dense = document.querySelector('main [data-msg-id="{world["dense_id"]}"]');
            return {{
              prose: getComputedStyle(dense.querySelector('.md p')).fontFamily,
              code: getComputedStyle(dense.querySelector('.md code')).fontFamily,
              rootFontSize: getComputedStyle(document.documentElement).fontSize,
              uiVar: document.documentElement.style.getPropertyValue('--ui-font'),
              monoVar: document.documentElement.style.getPropertyValue('--mono-font'),
              saved: JSON.parse(localStorage.getItem('irvc.settings') || '{{}}'),
            }};
            """
        )
        assert "JetBrains Mono" in switched["prose"], f"live UI font switch failed: {switched}"
        assert "JetBrains Mono" not in switched["code"], f"live code font switch failed: {switched}"
        assert switched["rootFontSize"] == "20px", f"granular font size step failed: {switched}"
        assert switched["saved"].get("font") == "jetbrains-mono", f"UI font not saved: {switched}"
        assert switched["saved"].get("monoFont") == "system-mono", f"code font not saved: {switched}"
        assert switched["saved"].get("fontSize") == 20, f"fontSize 20 not saved: {switched}"
        ov_20 = assert_no_horizontal_overflow(browser, "desktop 20px font")

        browser.run("open", base_url)
        browser.wait_for(
            f'return !!document.querySelector(\'main [data-msg-id="{world["dense_id"]}"] .md p\');',
            timeout=10.0,
            label="general reloaded with persisted font",
        )
        reloaded = browser.eval_json(
            f"""
            const dense = document.querySelector('main [data-msg-id="{world["dense_id"]}"]');
            return {{
              prose: getComputedStyle(dense.querySelector('.md p')).fontFamily,
              code: getComputedStyle(dense.querySelector('.md code')).fontFamily,
              rootFontSize: getComputedStyle(document.documentElement).fontSize,
              uiVar: document.documentElement.style.getPropertyValue('--ui-font'),
              monoVar: document.documentElement.style.getPropertyValue('--mono-font'),
            }};
            """
        )
        assert "JetBrains Mono" in reloaded["prose"], f"persisted UI font lost after reload: {reloaded}"
        assert "JetBrains Mono" in reloaded["uiVar"], f"pre-paint --ui-font missing after reload: {reloaded}"
        assert "JetBrains Mono" not in reloaded["code"], f"persisted code font lost after reload: {reloaded}"
        assert "JetBrains Mono" not in reloaded["monoVar"], f"pre-paint --mono-font wrong after reload: {reloaded}"
        assert reloaded["rootFontSize"] == "20px", f"persisted 20px fontSize lost after reload: {reloaded}"

        open_settings()
        select_field_option("UI font", "Figtree")
        select_field_option("code font", "JetBrains Mono")
        browser.eval_json(
            """
            const dec = document.querySelector('button[aria-label="decrease text size"]');
            if (!dec) throw new Error('decrease text size button not found');
            dec.click();
            const reset = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'reset');
            if (!reset) throw new Error('reset text size button not found');
            reset.click();
            return true;
            """
        )
        browser.eval_json(
            '[...document.querySelectorAll(\'[aria-label="color mode"] button, [aria-label="color mode"] [role="radio"]\')].find(x => x.textContent.includes("dark")).click(); return true;'
        )
        time.sleep(0.15)
        open_general()
        restored = browser.eval_json(
            f"""
            const dense = document.querySelector('main [data-msg-id="{world["dense_id"]}"]');
            return {{
              prose: getComputedStyle(dense.querySelector('.md p')).fontFamily,
              code: getComputedStyle(dense.querySelector('.md code')).fontFamily,
              time: getComputedStyle(dense.querySelector('time')).fontFamily,
              rootFontSize: getComputedStyle(document.documentElement).fontSize,
            }};
            """
        )
        assert "Figtree" in restored["prose"], f"UI font restore to Figtree failed: {restored}"
        assert "JetBrains Mono" in restored["code"], f"code font restore failed: {restored}"
        assert "JetBrains Mono" in restored["time"], f"time font restore failed: {restored}"
        assert restored["rootFontSize"] == "17px", f"fontSize restore to 17px failed: {restored}"
        return f"loaded={default_fonts['loaded']}, localWoff2={default_fonts['fontReqCount']}, 17px->20px->17px+reload verified (ov20={ov_20})"

    runner.check("self-hosted Figtree & JetBrains Mono fonts, semantic usage, settings & persistence", check_fonts)

    def check_topics_and_statuses():
        open_general()
        browser.eval_json(
            """
            const btn = document.querySelector('button[aria-label="set channel topic"]');
            if (!btn) throw new Error('set channel topic button not found');
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            'return !!document.querySelector(\'input[aria-label="channel topic"]\');',
            label="channel topic popover open",
        )
        browser.eval_json(
            """
            const input = document.querySelector('input[aria-label="channel topic"]');
            const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            d.set.call(input, 'staging release coordination and qa verification');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.closest('form').querySelector('button[type="submit"]').click();
            return true;
            """
        )
        browser.wait_for(
            """
            const topicBtn = document.querySelector('button[aria-label="edit channel topic"]');
            return !!topicBtn && topicBtn.textContent.includes('staging release coordination');
            """,
            label="channel topic rendered in header",
        )

        browser.eval_json(
            """
            const btn = document.querySelector('button[aria-label="set status"]');
            if (!btn) throw new Error('set status button not found');
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            'return !!document.querySelector(\'aside [aria-label="status editor"] input[aria-label="status message"]\');',
            label="inline status drawer open",
        )
        assert browser.eval_json('return document.querySelectorAll(\'[role="dialog"]\').length === 0;'), "status editor should not spawn floating dialog"
        browser.eval_json(
            """
            const input = document.querySelector('input[aria-label="status message"]');
            input.focus();
            const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            d.set.call(input, ':roc');
            input.setSelectionRange(4, 4);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
            """
        )
        browser.wait_for(
            'return document.querySelectorAll(\'aside [aria-label="status editor"] [role="listbox"] [role="option"]\').length > 0;',
            label="inline status shortcode autocomplete open",
        )
        assert browser.eval_json('return document.querySelectorAll(\'[role="dialog"]\').length === 0;'), "status autocomplete should not spawn floating dialog"
        browser.run("press", "Escape")
        time.sleep(0.08)
        assert browser.eval_json(
            'return !document.querySelector(\'aside [aria-label="status editor"] [role="listbox"]\') && !!document.querySelector(\'input[aria-label="status message"]\');'
        ), "status autocomplete Escape should keep drawer open"
        browser.eval_json(
            """
            const form = document.querySelector('input[aria-label="status message"]').closest('form');
            const input = form.querySelector('input[aria-label="status message"]');
            const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            d.set.call(input, '');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            const pickerBtn = form.querySelector('button[aria-label="emoji picker"]');
            if (!pickerBtn) throw new Error('status emoji picker button not found');
            pickerBtn.click();
            return true;
            """
        )
        browser.wait_for(
            'return !!document.querySelector(\'aside [aria-label="status editor"] button[aria-label="back to status"]\') && !!document.querySelector(\'aside [aria-label="status editor"] button[aria-label=":partyblob:"]\');',
            label="inline status emoji grid open",
        )
        assert browser.eval_json('return document.querySelectorAll(\'[role="dialog"]\').length === 0;'), "status emoji grid should not spawn floating dialog"
        browser.eval_json(
            """
            document.querySelector('aside [aria-label="status editor"] button[aria-label=":partyblob:"]').click();
            return true;
            """
        )
        browser.wait_for(
            """
            const input = document.querySelector('input[aria-label="status message"]');
            const img = input?.closest('form')?.querySelector('img.emoji-inline');
            return !!input && input.value.includes(':partyblob:') && !!img && img.complete && img.naturalWidth > 0;
            """,
            label="custom emoji inserted into status editor with live preview",
        )
        browser.eval_json(
            """
            const input = document.querySelector('input[aria-label="status message"]');
            const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            d.set.call(input, ':partyblob: shipping :rocket: topics and statuses');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.closest('form').querySelector('button[type="submit"]').click();
            return true;
            """
        )
        browser.wait_for(
            """
            const selfBtn = document.querySelector('button[aria-label="set status"]');
            const selfImg = selfBtn?.querySelector('img.emoji-inline');
            const rosterText = document.querySelector('aside')?.innerText || '';
            const rosterImgs = [...(document.querySelector('aside')?.querySelectorAll('img.emoji-inline') || [])];
            return !!selfBtn && !!selfImg && selfImg.complete && selfImg.naturalWidth > 0 && selfBtn.textContent.includes('shipping 🚀 topics and statuses') && rosterText.includes('shipping 🚀 topics and statuses') && rosterImgs.length >= 2;
            """,
            label="user emoji status rendered in sidebar footer and People roster",
        )
        ov_desktop = assert_no_horizontal_overflow(browser, "desktop topic and status")
        shot("19-desktop-topic-status.png")

        browser.run("open", base_url)
        browser.wait_for(
            """
            const topicBtn = document.querySelector('button[aria-label="edit channel topic"]');
            const selfBtn = document.querySelector('button[aria-label="set status"]');
            const selfImg = selfBtn?.querySelector('img.emoji-inline');
            return !!topicBtn && topicBtn.textContent.includes('staging release coordination') && !!selfBtn && !!selfImg && selfImg.complete && selfImg.naturalWidth > 0 && selfBtn.textContent.includes('shipping 🚀 topics and statuses');
            """,
            timeout=10.0,
            label="topic and emoji status persisted across reload",
        )

        long_topic = "release-window " + ("x" * 241)
        long_status = ":shipit: on-call " + ("y" * 103)
        world["bob"].request("PATCH", f"/api/channels/{world['channel_id']}/topic", {"topic": long_topic})
        world["bob"].request("PATCH", "/api/me/status", {"status": long_status})
        browser.wait_for(
            """
            const topicBtn = document.querySelector('button[aria-label="edit channel topic"]');
            const asideText = document.querySelector('aside')?.innerText || '';
            return !!topicBtn && topicBtn.textContent.startsWith('release-window xxx') && asideText.includes('on-call yyy');
            """,
            timeout=8.0,
            label="live WS topic and peer status updates received",
        )
        ov_long = assert_no_horizontal_overflow(browser, "desktop 256-char topic + 120-char status")
        header_check = browser.eval_json(
            """
            const hdr = document.querySelector('main header');
            const hashSvg = [...hdr.querySelectorAll('svg')].find(s => s.getBoundingClientRect().width > 0);
            const pinBtn = hdr.querySelector('button[aria-label*="pinned"]');
            return {
              hdrW: Math.round(hdr.getBoundingClientRect().width),
              hashW: hashSvg ? Math.round(hashSvg.getBoundingClientRect().width) : 0,
              pinRight: pinBtn ? Math.round(pinBtn.getBoundingClientRect().right) : 0,
              winW: window.innerWidth,
            };
            """
        )
        assert header_check["hashW"] == 16, f"channel header icon squished: {header_check}"
        assert header_check["pinRight"] <= header_check["winW"], f"header actions pushed off screen: {header_check}"

        browser.eval_json(
            """
            const bobBtn = [...document.querySelectorAll('aside ul li button')].find(b => b.textContent.includes('bob'));
            if (!bobBtn) throw new Error('bob user row not found');
            bobBtn.click();
            return true;
            """
        )
        browser.wait_for(
            """
            const hdr = document.querySelector('main header');
            const img = hdr?.querySelector('img.emoji-inline');
            return !!hdr && !!img && img.complete && img.naturalWidth > 0 && hdr.textContent.includes('bob') && hdr.textContent.includes('on-call yyy');
            """,
            timeout=8.0,
            label="DM header displays peer emoji status",
        )
        ov_dm = assert_no_horizontal_overflow(browser, "desktop DM header with 120-char peer status")

        open_general()
        world["bob"].request("PATCH", f"/api/channels/{world['channel_id']}/topic", {"topic": "staging release coordination and qa verification"})
        world["bob"].request("PATCH", "/api/me/status", {"status": ""})
        browser.wait_for(
            """
            const topicBtn = document.querySelector('button[aria-label="edit channel topic"]');
            return !!topicBtn && topicBtn.textContent.includes('staging release coordination');
            """,
            timeout=8.0,
            label="topic restored after stress check",
        )

        browser.run("network", "route", "**/api/v1/settings", "--body", '{"settings":{},"channels":[]}')
        browser.eval_json(
            """
            const s = JSON.parse(localStorage.getItem('irvc.settings') || '{}');
            s.fontSize = 'large';
            localStorage.setItem('irvc.settings', JSON.stringify(s));
            return true;
            """
        )
        browser.run("open", base_url)
        browser.wait_for(
            'return getComputedStyle(document.documentElement).fontSize === "19px";',
            timeout=10.0,
            label="legacy large fontSize migrated to 19px pre-paint",
        )
        browser.eval_json(
            """
            const s = JSON.parse(localStorage.getItem('irvc.settings') || '{}');
            s.fontSize = 22;
            localStorage.setItem('irvc.settings', JSON.stringify(s));
            return true;
            """
        )
        browser.run("open", base_url)
        browser.wait_for(
            'return getComputedStyle(document.documentElement).fontSize === "22px";',
            timeout=10.0,
            label="max 22px fontSize applied pre-paint",
        )
        ov_22 = assert_no_horizontal_overflow(browser, "desktop 22px max font + topic + status")
        browser.eval_json(
            """
            const s = JSON.parse(localStorage.getItem('irvc.settings') || '{}');
            s.fontSize = 17;
            localStorage.setItem('irvc.settings', JSON.stringify(s));
            return true;
            """
        )
        browser.run("network", "unroute", "**/api/v1/settings")
        browser.run("open", base_url)
        browser.wait_for(
            'return getComputedStyle(document.documentElement).fontSize === "17px";',
            timeout=10.0,
            label="restored 17px default fontSize",
        )
        return f"topic+status live WS+DM+256c/120c+legacy19px+22px ok (ov={ov_desktop}, long={ov_long}, dm={ov_dm}, 22px={ov_22})"

    runner.check("channel topics and user status messages: set, render, persist", check_topics_and_statuses)

    def check_option_a_and_single_surface_overlays():
        open_general()
        ta_base = browser.eval_json(
            """
            const form = document.querySelector('main form');
            const ta = form.querySelector('textarea');
            const fr = form.getBoundingClientRect();
            const r = ta.getBoundingClientRect();
            const btns = ['attach file', 'emoji picker', 'gif picker', 'send message'].map(lbl => {
              const br = form.querySelector(`button[aria-label="${lbl}"]`).getBoundingClientRect();
              return { lbl, top: br.top, h: br.height };
            });
            return { formW: fr.width, taW: r.width, top: r.top, bottom: r.bottom, btns };
            """
        )
        assert ta_base["taW"] >= ta_base["formW"] - 4, f"composer textarea not full width: {ta_base}"
        b_tops = [b["top"] for b in ta_base["btns"]]
        b_hs = [b["h"] for b in ta_base["btns"]]
        assert max(b_tops) - min(b_tops) <= 0.5 and max(b_hs) - min(b_hs) <= 0.5, f"composer action icons misaligned: {ta_base['btns']}"
        assert min(b_tops) >= ta_base["bottom"] - 1, f"composer action bar overlaps textarea: {ta_base}"
        browser.eval_json(
            """
            const ta = document.querySelector('main textarea');
            ta.focus();
            const d = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
            d.set.call(ta, 'hello @al world');
            ta.setSelectionRange(9, 9);
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            ta.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'l' }));
            return true;
            """
        )
        browser.wait_for(
            'return document.querySelectorAll(\'main form [role="listbox"] [role="option"]\').length >= 1;',
            label="main composer docked mention strip open",
        )
        ta_open = browser.eval_json(
            """
            const ta = document.querySelector('main textarea');
            const r = ta.getBoundingClientRect();
            const lb = ta.closest('form').querySelector('[role="listbox"]');
            return { top: r.top, bottom: r.bottom, stripH: lb.getBoundingClientRect().height, pos: getComputedStyle(lb).position };
            """
        )
        assert abs(ta_open["top"] - ta_base["top"]) <= 0.5 and abs(ta_open["bottom"] - ta_base["bottom"]) <= 0.5, (
            f"main composer textarea moved on docked strip open: base={ta_base} open={ta_open}"
        )
        assert ta_open["pos"] != "fixed" and 32 <= ta_open["stripH"] <= 42, f"unexpected strip layout: {ta_open}"

        browser.eval_json(
            """
            const opt = document.querySelector('main form [role="listbox"] [role="option"]');
            opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            opt.click();
            return true;
            """
        )
        time.sleep(0.08)
        mid_after = browser.eval_json(
            """
            const ta = document.querySelector('main textarea');
            const r = ta.getBoundingClientRect();
            return {
              val: ta.value,
              focused: document.activeElement === ta,
              start: ta.selectionStart,
              end: ta.selectionEnd,
              top: r.top,
              bottom: r.bottom,
            };
            """
        )
        assert mid_after["val"] == "hello @alice world", f"mid-string pill click corrupted value: {mid_after}"
        assert mid_after["focused"] and mid_after["start"] == 13 and mid_after["end"] == 13, (
            f"mid-string pill click lost focus or cursor: {mid_after}"
        )
        assert abs(mid_after["top"] - ta_base["top"]) <= 0.5 and abs(mid_after["bottom"] - ta_base["bottom"]) <= 0.5, (
            f"main composer textarea moved on docked strip close: base={ta_base} after={mid_after}"
        )
        browser.eval_json(
            """
            const ta = document.querySelector('main textarea');
            const d = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
            d.set.call(ta, '');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
            """
        )

        browser.eval_json(
            """
            const rows = [...document.querySelectorAll('main [data-msg-id]')];
            rows.at(-1).querySelector('button[aria-label="message actions"]').click();
            return true;
            """
        )
        browser.wait_for(
            'return !!document.querySelector(\'button[aria-label="more reactions"]\');',
            label="bottom message actions open",
        )
        browser.eval_json('document.querySelector(\'button[aria-label="more reactions"]\').click(); return true;')
        browser.wait_for(
            'return !!document.querySelector(\'[role="dialog"][aria-label="emoji picker"]\');',
            label="bottom message morphed emoji picker open",
        )
        time.sleep(0.12)
        morphed = browser.eval_json(
            """
            const picker = document.querySelector('[role="dialog"][aria-label="emoji picker"]');
            const r = picker.getBoundingClientRect();
            return {
              dialogs: document.querySelectorAll('[role="dialog"]').length,
              hasBack: !!picker.querySelector('button[aria-label="back to message actions"]'),
              left: r.left,
              right: r.right,
              top: r.top,
              bottom: r.bottom,
              h: r.height,
              iw: window.innerWidth,
              ih: window.innerHeight,
            };
            """
        )
        assert morphed["dialogs"] == 1 and morphed["hasBack"], f"expected single morphed surface with back button: {morphed}"
        assert morphed["left"] >= -0.5 and morphed["right"] <= morphed["iw"] + 0.5, f"morphed picker horizontal clip: {morphed}"
        assert morphed["top"] >= -0.5 and morphed["bottom"] <= morphed["ih"] + 0.5, f"morphed picker vertical clip: {morphed}"
        assert morphed["h"] >= 180, f"bottom morphed picker squished: {morphed}"
        browser.eval_json('document.querySelector(\'button[aria-label="back to message actions"]\').click(); return true;')
        browser.wait_for(
            'return !!document.querySelector(\'button[aria-label="more reactions"]\');',
            label="back button returned to toolbar",
        )
        browser.run("press", "Escape")
        time.sleep(0.1)

        set_viewport(320, 568)
        time.sleep(0.12)
        browser.eval_json('document.querySelector(\'button[aria-label="open navigation"]\').click(); return true;')
        time.sleep(0.25)
        browser.eval_json('document.querySelector(\'button[aria-label="set status"]\').click(); return true;')
        browser.wait_for(
            'return !!document.querySelector(\'aside [aria-label="status editor"] input[aria-label="status message"]\');',
            label="mobile 320px inline status drawer open",
        )
        assert browser.eval_json('return document.querySelectorAll(\'[role="dialog"]\').length === 0;'), "mobile status drawer spawned dialog"
        browser.eval_json('document.querySelector(\'aside [aria-label="status editor"] button[aria-label="emoji picker"]\').click(); return true;')
        browser.wait_for(
            'return !!document.querySelector(\'aside [aria-label="status editor"] button[aria-label="back to status"]\');',
            label="mobile 320px inline status emoji grid open",
        )
        ov_m320 = assert_no_horizontal_overflow(browser, "mobile 320x568 inline status emoji grid")
        browser.eval_json('document.querySelector(\'aside [aria-label="status editor"] button[aria-label="close status editor"]\').click(); return true;')
        browser.eval_json('document.querySelector(\'button[aria-label="close navigation"]\')?.click() || document.querySelector(\'.bg-scrim\')?.click(); return true;')
        time.sleep(0.2)
        set_viewport(1280, 800)
        time.sleep(0.12)
        return f"stationary=ok, stripH={ta_open['stripH']:.0f}px, bottomMorphH={morphed['h']:.0f}px, mobile320={ov_m320}"

    runner.check("Option A docked strip, stationary textarea, and single-surface overlays", check_option_a_and_single_surface_overlays)

    def check_unread_favicon():
        open_general()
        initial = browser.eval_json(
            """
            const href = document.querySelector('link[rel="icon"]')?.getAttribute('href') || '';
            return { title: document.title, hasRedDot: href.includes('%23ef4444') };
            """
        )
        assert not initial["hasRedDot"], f"expected clean favicon when read: {initial}"

        world["bob"].request(
            "POST",
            f"/api/channels/{world['media_scroll_id']}/messages",
            {"body": "unread favicon ping"},
        )
        browser.wait_for(
            """
            const href = document.querySelector('link[rel="icon"]')?.getAttribute('href') || '';
            return href.includes('%23ef4444') && document.title.startsWith('(');
            """,
            timeout=8.0,
            label="favicon red dot shown on unread message",
        )

        browser.eval_json(
            """
            const btn = [...document.querySelectorAll('aside button')].find(b => b.textContent.trim().startsWith('media-scroll'));
            if (!btn) throw new Error('media-scroll channel button not found');
            btn.click();
            return true;
            """
        )
        browser.wait_for(
            """
            const href = document.querySelector('link[rel="icon"]')?.getAttribute('href') || '';
            return !href.includes('%23ef4444') && document.title === 'irvc';
            """,
            timeout=8.0,
            label="favicon red dot cleared after reading",
        )
        open_general()
        return "clean -> red dot on unread -> cleared on read"

    runner.check("favicon red dot badge on unread messages", check_unread_favicon)

    def check_narrow_desktop():
        set_viewport(900, 700)
        open_tall_thread()
        metrics = browser.eval_json(
            f"""
            const aside = document.querySelector('aside[aria-label="thread"]');
            const root = aside.querySelector('[data-msg-id="{world["tall_root_id"]}"]');
            const list = aside.querySelector('.overflow-y-auto.overscroll-contain');
            return {{
              listH: list ? list.getBoundingClientRect().height : 0,
              rootScrollable: root.scrollHeight > root.clientHeight,
            }};
            """
        )
        assert metrics["listH"] >= 160, f"narrow desktop replies area too small: {metrics}"
        assert metrics["rootScrollable"], f"narrow desktop root not scrollable: {metrics}"
        ov = assert_no_horizontal_overflow(browser, "narrow desktop 900x700")
        shot("07-narrow-900x700-thread.png")
        browser.run("press", "Escape")
        time.sleep(0.12)
        return f"replies={metrics['listH']:.0f}px, overflow={ov}"

    runner.check("viewport 900x700 narrow desktop with tall thread", check_narrow_desktop)

    def check_mobile():
        set_viewport(390, 844)
        sidebar_btn = browser.eval_json(
            'return !!document.querySelector(\'button[aria-label="close navigation"]\');'
        )
        if sidebar_btn:
            browser.eval_json(
                'document.querySelector(\'button[aria-label="close navigation"]\').click(); return true;'
            )
            time.sleep(0.2)
        browser.eval_json(
            f"""
            const dense = document.querySelector('main [data-msg-id="{world["dense_id"]}"]');
            dense.scrollIntoView({{ block: 'start' }});
            return true;
            """
        )
        time.sleep(0.2)
        table_info = browser.eval_json(
            f"""
            const dense = document.querySelector('main [data-msg-id="{world["dense_id"]}"]');
            const wrap = dense.querySelector('.md-table');
            wrap.scrollLeft = 80;
            const scrolled = wrap.scrollLeft;
            wrap.scrollLeft = 0;
            return {{ sw: wrap.scrollWidth, cw: wrap.clientWidth, scrolled, overflowX: getComputedStyle(wrap).overflowX }};
            """
        )
        assert table_info["sw"] > table_info["cw"], f"mobile wide table did not scroll: {table_info}"
        assert table_info["scrolled"] > 0, f"mobile wide table scrollLeft stayed 0: {table_info}"
        assert table_info["overflowX"] in ("auto", "scroll"), f"mobile table wrap overflowX={table_info['overflowX']}"
        ov_chan = assert_no_horizontal_overflow(browser, "mobile 390x844 channel")
        shot("08-mobile-390x844-channel.png")

        open_tall_thread()
        t_metrics = browser.eval_json(
            f"""
            const aside = document.querySelector('aside[aria-label="thread"]');
            const root = aside.querySelector('[data-msg-id="{world["tall_root_id"]}"]');
            const list = aside.querySelector('.overflow-y-auto.overscroll-contain');
            const wrap = root.querySelector('.md-table');
            return {{
              listH: list ? list.getBoundingClientRect().height : 0,
              rootScrollable: root.scrollHeight > root.clientHeight,
              tableSW: wrap.scrollWidth,
              tableCW: wrap.clientWidth,
            }};
            """
        )
        assert t_metrics["listH"] >= 160, f"mobile thread replies too small: {t_metrics}"
        assert t_metrics["rootScrollable"], f"mobile thread root not scrollable: {t_metrics}"
        assert t_metrics["tableSW"] > t_metrics["tableCW"], f"mobile thread table not scrollable: {t_metrics}"
        ov_thread = assert_no_horizontal_overflow(browser, "mobile 390x844 thread")
        shot("09-mobile-390x844-thread.png")
        browser.run("press", "Escape")
        time.sleep(0.15)

        browser.eval_json(
            f"""
            const row = document.querySelector('main [data-msg-id="{world["portrait_id"]}"]');
            row.scrollIntoView({{ block: 'center' }});
            row.querySelector('button[aria-label="zoom huge-portrait.png"]').click();
            return true;
            """
        )
        browser.wait_for(
            """
            const img = document.querySelector('img.lightbox-img');
            return !!img && img.complete && img.naturalWidth === 1000 && img.naturalHeight === 2400;
            """,
            label="mobile portrait lightbox loaded",
        )
        time.sleep(0.15)
        mob_fit = browser.eval_json(
            """
            const img = document.querySelector('img.lightbox-img');
            const bar = document.querySelector('[role="toolbar"][aria-label="image zoom controls"]');
            const r = img.getBoundingClientRect();
            const b = bar.getBoundingClientRect();
            return {
              left: r.left,
              top: r.top,
              right: r.right,
              bottom: r.bottom,
              width: r.width,
              height: r.height,
              barTop: b.top,
              barRight: b.right,
              iw: window.innerWidth,
              ih: window.innerHeight,
              sw: document.documentElement.scrollWidth,
              sh: document.documentElement.scrollHeight,
            };
            """
        )
        assert mob_fit["left"] >= 0 and mob_fit["top"] >= 0 and mob_fit["right"] <= mob_fit["iw"] and mob_fit["bottom"] <= mob_fit["ih"], f"#26 mobile portrait overflows viewport: {mob_fit}"
        assert mob_fit["barTop"] >= 0 and mob_fit["barRight"] <= mob_fit["iw"], f"#26 mobile toolbar out of bounds: {mob_fit}"
        assert mob_fit["sw"] <= mob_fit["iw"] and mob_fit["sh"] <= mob_fit["ih"], f"#26 mobile document overflow while lightbox open: {mob_fit}"
        shot("13-mobile-lightbox-portrait.png")
        browser.run("press", "Escape")
        time.sleep(0.12)
        assert browser.eval_json('return !document.querySelector("img.lightbox-img");'), "#26 mobile Escape did not close lightbox"
        return f"channel overflow={ov_chan} (table={table_info['sw']}/{table_info['cw']}px), thread replies={t_metrics['listH']:.0f}px overflow={ov_thread}, mobile lightbox={mob_fit['width']:.0f}x{mob_fit['height']:.0f}"

    runner.check("viewport 390x844 mobile wide table and tall thread", check_mobile)

    def check_user_avatars():
        set_viewport(1280, 800)
        bob_png = make_png(300, 180, (48, 128, 196), (92, 168, 224))
        bob_res = world["bob"].upload(
            "/api/v1/me/avatar", "file", "bob-avatar.png", "image/png", bob_png, method="PUT"
        )
        assert bob_res.get("avatar", "").startswith("/api/media/av_"), f"bob avatar upload failed: {bob_res}"
        time.sleep(0.25)

        default_off = browser.eval_json(
            """
            const avEls = document.querySelectorAll('[data-avatar]');
            const avReqs = performance
              .getEntriesByType('resource')
              .filter(e => e.name.includes('/media/av_'));
            return { avCount: avEls.length, avReqs: avReqs.length };
            """
        )
        assert default_off["avCount"] == 0, f"expected 0 avatar DOM nodes when default off: {default_off}"
        assert default_off["avReqs"] == 0, f"expected 0 avatar media requests when default off: {default_off}"

        open_settings()
        initial_checked = browser.eval_json(
            """
            const btn = [...document.querySelectorAll('button[role="switch"]')]
              .find(b => b.closest('div,label')?.textContent?.includes('show avatars'));
            if (!btn) throw new Error('show avatars switch not found');
            const initial = btn.getAttribute('aria-checked');
            btn.click();
            return initial;
            """
        )
        assert initial_checked == "false", f"show avatars should default false: {initial_checked}"
        browser.wait_for(
            """
            const btn = [...document.querySelectorAll('button[role="switch"]')]
              .find(b => b.closest('div,label')?.textContent?.includes('show avatars'));
            return btn?.getAttribute('aria-checked') === 'true';
            """,
            label="show avatars toggle turned on",
        )

        alice_avatar_path = out_dir / "_tmp_alice_avatar.png"
        alice_avatar_path.write_bytes(make_png(280, 200, (180, 72, 96), (220, 118, 140)))
        browser.run("upload", '#settings-profile input[type="file"]', str(alice_avatar_path))
        alice_avatar_path.unlink(missing_ok=True)
        browser.wait_for(
            """
            return !![...document.querySelectorAll('#settings-profile button')]
              .find(b => b.textContent?.trim().toLowerCase() === 'save avatar');
            """,
            label="cropper save avatar button visible",
        )
        browser.eval_json(
            """
            const saveBtn = [...document.querySelectorAll('#settings-profile button')]
              .find(b => b.textContent?.trim().toLowerCase() === 'save avatar');
            saveBtn.click();
            return true;
            """
        )
        browser.wait_for(
            """
            const img = document.querySelector('#settings-profile img[src*="/media/av_"]');
            return !!img && img.complete && img.naturalWidth === 256 && img.naturalHeight === 256;
            """,
            timeout=10.0,
            label="uploaded 256x256 avatar rendered in profile",
        )

        switch_channel("general", world["tall_root_id"])
        browser.wait_for(
            """
            const imgs = [...document.querySelectorAll('[data-avatar] img')];
            return imgs.length >= 2 && imgs.every(i => i.complete && i.naturalWidth > 0);
            """,
            timeout=10.0,
            label="option 1 avatars rendered in channel and sidebar",
        )
        opt1 = browser.eval_json(
            """
            const msgAv = document.querySelector('main [data-msg-id] [data-avatar]');
            const sbAv = document.querySelector('aside [data-avatar]');
            const footerBtn = document.querySelector('aside button[aria-label="edit profile avatar"] [data-avatar]');
            return {
              msgW: msgAv ? Math.round(msgAv.getBoundingClientRect().width) : 0,
              sbW: sbAv ? Math.round(sbAv.getBoundingClientRect().width) : 0,
              footerW: footerBtn ? Math.round(footerBtn.getBoundingClientRect().width) : 0,
            };
            """
        )
        assert opt1["msgW"] == 28, f"expected 28px message avatar: {opt1}"
        assert opt1["sbW"] == 20, f"expected 20px sidebar avatar: {opt1}"
        assert opt1["footerW"] == 20, f"expected 20px footer avatar: {opt1}"
        ov_desktop = assert_no_horizontal_overflow(browser, "option 1 avatars desktop")

        set_viewport(390, 844)
        ov_mob = assert_no_horizontal_overflow(browser, "option 1 avatars mobile 390px")
        set_viewport(1280, 800)

        browser.eval_json(
            'document.querySelector(\'aside button[aria-label="edit profile avatar"]\').click(); return true;'
        )
        browser.wait_for(
            'return !!document.querySelector("#settings-profile");',
            label="footer avatar jumped to settings profile",
        )
        browser.eval_json(
            """
            const rm = [...document.querySelectorAll('#settings-profile button')]
              .find(b => b.textContent?.trim().toLowerCase() === 'remove');
            if (!rm) throw new Error('remove avatar button not found');
            rm.click();
            return true;
            """
        )
        browser.wait_for(
            'return !document.querySelector(\'#settings-profile img[src*="/media/av_"]\');',
            timeout=8.0,
            label="alice avatar removed back to monogram",
        )

        browser.eval_json(
            """
            const btn = [...document.querySelectorAll('button[role="switch"]')]
              .find(b => b.closest('div,label')?.textContent?.includes('show avatars'));
            btn.click();
            return true;
            """
        )
        switch_channel("general", world["tall_root_id"])
        off_again = browser.eval_json("return document.querySelectorAll('[data-avatar]').length;")
        assert off_again == 0, f"expected 0 avatars after turning off, got {off_again}"
        world["bob"].request("DELETE", "/api/v1/me/avatar")
        return f"defaultOff=0, opt1={opt1['msgW']}/{opt1['sbW']}/{opt1['footerW']}px, overflow={ov_desktop}/{ov_mob}, upload+delete ok"

    runner.check("user avatars default-off, opt-in option 1, upload cropper, and delete", check_user_avatars)

    def check_smart_auto_reload():
        set_viewport(1280, 800)
        with urllib.request.urlopen(f"{base_url}/", timeout=10) as resp:
            root_cc = resp.headers.get("Cache-Control", "")
            root_html = resp.read().decode("utf-8")
        assert root_cc == "no-cache", f"expected Cache-Control: no-cache on /, got {root_cc!r}"
        asset_match = re.search(r'["\'](/assets/[^"\']+)["\']', root_html)
        assert asset_match, "could not find hashed /assets/ reference in index.html"
        asset_path = asset_match.group(1)
        with urllib.request.urlopen(f"{base_url}{asset_path}", timeout=10) as resp:
            asset_cc = resp.headers.get("Cache-Control", "")
        assert "immutable" in asset_cc and "31536000" in asset_cc, (
            f"expected immutable 1y Cache-Control on {asset_path}, got {asset_cc!r}"
        )

        browser.wait_for(
            "return !!document.querySelector('main textarea');",
            label="main composer visible for smart reload check",
        )
        browser.eval_json(
            """
            window.__qa_build_marker = 'v1';
            const ta = document.querySelector('main textarea');
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
            setter.call(ta, 'unsent draft stays intact');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            return ta.value;
            """
        )

        index_path = world["index_path"]
        updated_html = index_path.read_text(encoding="utf-8").replace(
            "</head>", '<meta name="qa-build" content="v2" /></head>', 1
        )
        index_path.write_text(updated_html, encoding="utf-8")
        st = index_path.stat()
        os.utime(index_path, (st.st_atime, st.st_mtime + 2))
        world["bob"].request("PATCH", "/api/me/status", {"status": "deploy v2"})

        browser.wait_for(
            """
            const btn = [...document.querySelectorAll('main header button')]
              .find(b => b.textContent && b.textContent.toLowerCase().includes('update ready'));
            return !!btn;
            """,
            label="update ready button while composer busy",
        )
        shot("14-update-ready-banner.png")
        time.sleep(1.2)
        busy_state = browser.eval_json(
            """
            const ta = document.querySelector('main textarea');
            const btn = [...document.querySelectorAll('main header button')]
              .find(b => b.textContent && b.textContent.toLowerCase().includes('update ready'));
            return {
              marker: window.__qa_build_marker || null,
              draft: ta ? ta.value : null,
              hasBtn: !!btn,
            };
            """
        )
        assert busy_state["marker"] == "v1", f"reloaded while user had unsent draft: {busy_state}"
        assert busy_state["draft"] == "unsent draft stays intact", f"draft lost while busy: {busy_state}"
        assert busy_state["hasBtn"], f"update ready button disappeared while busy: {busy_state}"

        browser.eval_json(
            """
            const ta = document.querySelector('main textarea');
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
            setter.call(ta, '');
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
            """
        )
        browser.wait_for(
            """
            const hasMeta = !!document.querySelector('meta[name="qa-build"][content="v2"]');
            const ready = !!document.querySelector('main textarea');
            return hasMeta && ready && window.__qa_build_marker === undefined;
            """,
            timeout=15.0,
            label="auto reload once composer cleared",
        )
        after = browser.eval_json(
            """
            const btn = [...document.querySelectorAll('main header button')]
              .find(b => b.textContent && b.textContent.toLowerCase().includes('update ready'));
            return {
              guard: sessionStorage.getItem('irvc.reloadedBuild'),
              hasBtn: !!btn,
              hasMeta: !!document.querySelector('meta[name="qa-build"][content="v2"]'),
            };
            """
        )
        assert after["guard"], f"expected sessionStorage loop guard after auto-reload: {after}"
        assert not after["hasBtn"], f"update ready button still shown after reload: {after}"
        assert after["hasMeta"], f"new index.html not served after reload: {after}"
        world["bob"].request("PATCH", "/api/me/status", {"status": ""})
        return f"root={root_cc}, asset=immutable, busy held draft, idle auto-reloaded (guard={after['guard']})"

    runner.check("smart auto-reload and cache headers", check_smart_auto_reload)

    def check_console_and_errors():
        errors_raw = browser.run("errors", "--json")
        console_raw = browser.run("console", "--json")
        err_data = json.loads(errors_raw)
        con_data = json.loads(console_raw)
        page_errors = err_data.get("data", {}).get("errors", []) if isinstance(err_data, dict) else []
        messages = con_data.get("data", {}).get("messages", []) if isinstance(con_data, dict) else []
        console_errors = [m for m in messages if str(m.get("type", "")).lower() == "error"]
        assert not page_errors, f"uncaught page errors: {page_errors}"
        assert not console_errors, f"console errors: {console_errors}"
        return f"0 console errors, 0 page errors ({len(messages)} console entries)"

    runner.check("zero console errors and zero uncaught page errors", check_console_and_errors)


def main():
    parser = argparse.ArgumentParser(description="Run adversarial UI stress and fuzz checks against irvc")
    parser.add_argument("--out-dir", type=pathlib.Path, default=None)
    parser.add_argument("--binary", type=pathlib.Path, default=None)
    parser.add_argument("--build-web", action="store_true")
    args = parser.parse_args()

    repo_root = pathlib.Path(__file__).resolve().parent.parent
    if args.build_web or not (repo_root / "web" / "dist" / "index.html").exists():
        subprocess.run(["npm", "--prefix", str(repo_root / "web"), "run", "build"], check=True)

    tmpdir = pathlib.Path(tempfile.mkdtemp(prefix="irvc-qa-stress-"))
    out_dir = args.out_dir if args.out_dir is not None else tmpdir / "screenshots"
    keep_tmp = args.out_dir is None
    server_proc = None
    session = f"irvc-qa-{os.getpid()}"
    browser = Browser(session)
    runner = Runner()

    try:
        binary = args.binary
        if binary is None:
            binary = tmpdir / "irvc"
            subprocess.run(["go", "build", "-o", str(binary), "."], cwd=str(repo_root), check=True)

        db_path = tmpdir / "irvc.db"
        media_dir = tmpdir / "media"
        emoji_dir = tmpdir / "emojis"
        dist_dir = tmpdir / "web" / "dist"
        media_dir.mkdir(parents=True, exist_ok=True)
        emoji_dir.mkdir(parents=True, exist_ok=True)
        dist_dir.mkdir(parents=True, exist_ok=True)
        index_path = dist_dir / "index.html"
        shutil.copy2(repo_root / "web" / "dist" / "index.html", index_path)
        (dist_dir / "assets").symlink_to(repo_root / "web" / "dist" / "assets", target_is_directory=True)
        (emoji_dir / "shipit.png").write_bytes(make_png(64, 64, (45, 165, 110), (85, 205, 150)))
        (emoji_dir / "partyblob.png").write_bytes(make_png(64, 64, (220, 150, 40), (245, 195, 85)))

        tok_alice = create_invite(binary, db_path, repo_root)
        tok_bob = create_invite(binary, db_path, repo_root)

        port = free_port()
        base_url = f"http://127.0.0.1:{port}"
        env = os.environ.copy()
        env["IRVC_SESSION_SECRET"] = secrets.token_hex(32)
        env["GIN_MODE"] = "release"

        log_path = tmpdir / "server.log"
        server_log = log_path.open("wb")
        server_proc = subprocess.Popen(
            [
                str(binary),
                "--listen",
                f"127.0.0.1:{port}",
                "--db",
                str(db_path),
                "--media-dir",
                str(media_dir),
                "--emoji-dir",
                str(emoji_dir),
                "--custom-emojis",
            ],
            cwd=str(tmpdir),
            env=env,
            stdout=server_log,
            stderr=subprocess.STDOUT,
        )

        wait_server(base_url, tok_alice, server_proc, log_path)
        world = seed_world(base_url, tok_alice, tok_bob, tmpdir)
        world["index_path"] = index_path
        run_suite(browser, base_url, world, out_dir, runner)

        total_dt = time.monotonic() - runner.started
        passed = sum(1 for _, ok, _, _ in runner.results if ok)
        print(f"SUMMARY: {passed}/{len(runner.results)} checks passed in {total_dt:.2f}s (screenshots: {out_dir})")
    finally:
        try:
            browser.run("close", check=False)
        except Exception:
            pass
        if server_proc is not None:
            server_proc.terminate()
            try:
                server_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server_proc.kill()
        if not keep_tmp:
            shutil.rmtree(tmpdir, ignore_errors=True)


if __name__ == "__main__":
    main()
