"""Exercise the production UI and actual WebAssembly core using an original test ROM."""
import functools
import hashlib
import io
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
from pathlib import Path
import struct
import sys
import tempfile
import threading
from playwright.sync_api import sync_playwright, expect
from PIL import Image
from time import monotonic


def test_disc(variant):
    # PS-X EXE writes a marker and a running counter to emulated PlayStation RAM.
    # The delay loop keeps the counter readable across a resumed animation frame.
    instructions = [
        0x3c088002,                     # lui t0, 0x8002
        0x3c093153, 0x35295056,         # "VPS1" in little endian
        0xad090000,                     # sw t1, 0(t0)
        0x3c094b43, 0x35294843,         # "CHCK"
        0xad090004,                     # sw t1, 4(t0)
        0x240a0000 | variant,           # starting counter
        0xad0a0008,                     # loop: sw t2, 8(t0)
        0x3c0b0002,                     # delay = 131072
        0x256bffff, 0x1560fffe, 0,      # decrement and branch
        0x254a0001, 0x1000fff9, 0,      # counter++, branch to loop
    ]
    header = bytearray(2048)
    header[:8] = b"PS-X EXE"
    for offset, value in [(0x10,0x80010000),(0x18,0x80010000),(0x1c,2048),(0x30,0x801fff00)]:
        struct.pack_into("<I",header,offset,value)
    body = struct.pack("<"+"I"*len(instructions),*instructions)
    return bytes(header) + body.ljust(2048,b"\0")


class PlayerServer(SimpleHTTPRequestHandler):
    def do_GET(self):
        name = self.path.partition("?")[0]
        if name in ("/disc.json","/test.exe") and self.server.with_disc:
            body = self.server.rom if name == "/test.exe" else self.server.manifest
            self.send_response(200)
            self.send_header("Content-Type","application/octet-stream" if name.endswith("exe") else "application/json")
            self.send_header("Content-Length",str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            super().do_GET()

    def do_HEAD(self):
        if self.path == "/test.exe":
            self.send_response(200)
            self.send_header("Content-Length",str(len(self.server.rom)))
            self.end_headers()
        else:
            super().do_HEAD()

    def log_message(self, *args):
        pass


counter_js = """() => {
  const emu = document.querySelector('iframe')?.contentWindow.EJS_emulator;
  if (!emu?.started) return -1;
  const bytes = emu.gameManager.getState();
  const marker = [86,80,83,49,67,72,67,75];
  let at = -1;
  while ((at = bytes.indexOf(marker[0],at+1)) >= 0) {
    if (marker.every((n,i)=>bytes[at+i]===n))
      return new DataView(bytes.buffer,bytes.byteOffset+at+8,4).getUint32(0,true);
  }
  return -1;
}"""


def check_controls(page, chromium):
    page.evaluate("""() => {
      const manager = document.querySelector("iframe").contentWindow.EJS_emulator.gameManager;
      const send = manager.simulateInput.bind(manager);
      window.padEvents = [];
      manager.simulateInput = (p, key, value) => { window.padEvents.push([key,value]); return send(p,key,value); };
    }""")
    pad = page.locator("#pad")
    if not pad.is_visible():
        page.click("#pad-toggle")
    pad.scroll_into_view_if_needed()
    def point(name, ident):
        rect = pad.get_by_role("button", name=name, exact=True).bounding_box()
        return {"x":rect["x"]+rect["width"]/2, "y":rect["y"]+rect["height"]/2, "id":ident}
    up, right, cross = point("Up",1), point("Right",1), point("Cross",2)
    assert page.locator("#pad .north").first.evaluate("el => getComputedStyle(el).userSelect || getComputedStyle(el).webkitUserSelect") == "none"
    if chromium:
        touch = page.context.new_cdp_session(page)
        def dispatch(kind, points):
            touch.send("Input.dispatchTouchEvent", {"type":kind,"touchPoints":points})
        dispatch("touchStart",[up])
        dispatch("touchMove",[right])
        dispatch("touchEnd",[])
        dispatch("touchStart",[right])
        dispatch("touchStart",[right,cross])
        dispatch("touchEnd",[])
        dispatch("touchStart",[up])
        dispatch("touchCancel",[])
        events = page.evaluate("window.padEvents")
        assert events[:4] == [[4,1],[4,0],[7,1],[7,0]], events
        for key in [4,7,0]:
            expected = [1,0] if key == 0 else [1,0,1,0]
            assert [v for k,v in events if k == key] == expected, events
    else:
        page.touchscreen.tap(up["x"], up["y"])
        assert page.evaluate("window.padEvents") == [[4,1],[4,0]]
    assert page.locator("#pad .held").count() == 0
    assert page.evaluate("getSelection().toString()") == ""
    print("PASS: touch controls release emulator input and prevent label selection.", flush=True)


def export_backup(page, directory):
    with page.expect_download() as pending:
        page.click("#export-save")
    backup = Path(directory) / "progress.vps1save"
    pending.value.save_as(backup)
    assert backup.read_bytes().startswith(b"VPS1SAVE")
    return backup


def import_backup(page, backup):
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator("#backup-file").set_input_files(backup)
    expect(page.locator("#status")).to_have_text("Imported backup restored.")


def verify_diagnostics(page):
    panel = page.locator("#diagnostics")
    assert not panel.evaluate("el=>el.open")
    panel.locator("summary").first.click()
    summary = page.locator("#diag-summary")
    expect(summary).to_contain_text("Ready offline")
    expect(summary).to_contain_text("0 MB downloaded")
    expect(summary).to_contain_text("Checkpoint restored")
    quota = page.evaluate("""async () => {
      try { return (await navigator.storage?.estimate?.())?.quota || 0; } catch { return 0; }
    }""")
    expect(summary).to_contain_text("estimated site quota" if quota > 0 else "Site quota unavailable")
    expect(summary).to_contain_text(re.compile("MB (site storage used|of disc stored)"))
    if "--webkit" not in sys.argv:
        page.context.grant_permissions(["clipboard-read","clipboard-write"])
        page.click("#copy-report")
        expect(page.locator("#copy-result")).to_have_text("Report copied.")
        copied = page.evaluate("navigator.clipboard.readText()")
        assert "Checkpoint restored" in copied and "Violet Pocket PS1" in copied
    # The fallback must work without clipboard permission, including on mobile.
    page.evaluate("""() => Object.defineProperty(navigator,'clipboard',{
      configurable:true,value:{writeText:()=>Promise.reject(new Error("Denied"))}
    })""")
    page.click("#copy-report")
    fallback = page.locator("#report-text")
    expect(fallback).to_be_visible()
    report = fallback.input_value()
    assert "Disc ready" in report and "Checkpoint restored" in report and len(report) < 50000
    assert fallback.evaluate("el=>el.selectionEnd-el.selectionStart") == len(report)
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    print("PASS: on-device diagnostics, cache usage, restore details and copy fallback.",flush=True)


def verify_bundled(page, url, host):
    manifest_response = page.request.get(url.rstrip("/") + "/disc.json")
    assert manifest_response.ok, f"Disc manifest returned HTTP {manifest_response.status}"
    manifest = manifest_response.json()
    if os.environ.get("EXPECTED_DISC"):
        assert manifest and manifest["id"] == os.environ["EXPECTED_DISC"], "Public disc manifest differs from the deployed build."
    if not manifest:
        print("No release disc to test.")
        return
    transfers = []
    page.on("request", lambda req: transfers.append(req.url) if "/media/" in req.url else None)
    page.goto(url)
    page.wait_for_function("""() => {
      const s = document.getElementById("status");
      return s.classList.contains("error") || s.textContent === "Playing Crash Bandicoot.";
    }""", timeout=240000)
    assert page.locator("#status").text_content() == "Playing Crash Bandicoot."
    frame = page.frame_locator("iframe").locator("canvas").first
    expect(frame).to_be_visible()
    first_frame = None
    deadline = monotonic() + 100
    while monotonic() < deadline:
        shot = Image.open(io.BytesIO(frame.screenshot())).convert("RGB").resize((80, 60))
        if len(set(shot.getdata())) >= 32:
            pixels = shot.tobytes()
            if first_frame is not None and pixels != first_frame:
                break
            first_frame = pixels
        page.wait_for_timeout(750)
    else:
        raise AssertionError("The released disc did not render two distinct game frames.")
    expect(page.locator("#disc-cache")).to_contain_text("Disc saved on this device")
    assert transfers, "First load did not exercise the disc download"
    check_controls(page, "--webkit" not in sys.argv)
    with tempfile.TemporaryDirectory() as directory:
        import_backup(page, export_backup(page, directory))
    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide'))")
    expect(page.locator("#status")).to_contain_text("Progress saved")
    events = page.evaluate("window.playerLogs")
    expect(page.locator("#offline-status")).to_have_text("Ready offline", timeout=90000)
    transfers.clear()
    page.goto("about:blank")
    if "--webkit" in sys.argv:
        # WebKit's inspector offline override can reject navigation before a worker sees it.
        # Disconnect the actual origin and use a new URL absent from the HTTP cache.
        host.shutdown()
        host.server_close()
    else:
        page.context.set_offline(True)
    page.goto(url + "?offline-relaunch", wait_until="domcontentloaded")
    expect(page.locator("#status")).to_have_text("Latest autosave restored.", timeout=240000)
    expect(page.locator("#disc-cache")).to_contain_text("Disc loaded from this device")
    assert not transfers, f"Warm boot requested {len(transfers)} disc parts"
    events.extend(page.evaluate("window.playerLogs"))
    disc_events = [details for name, details in events if name == "Disc ready"]
    assert len(disc_events) == 2, disc_events
    assert disc_events[0]["downloadedBytes"] == manifest["size"], disc_events[0]
    assert disc_events[1]["cachedBytes"] == manifest["size"] and disc_events[1]["downloadedBytes"] == 0, disc_events[1]
    assert any(name == "Checkpoint saved" and details["reason"] == "pagehide" for name, details in events), events
    assert any(name == "Checkpoint restored" and details["slot"] == "auto" for name, details in events), events
    expect(page.locator("#offline-status")).to_have_text("Ready offline")
    page.locator("#history-panel summary").click()
    expect(page.locator("#restore-history")).to_be_enabled()
    page.once("dialog",lambda dialog: dialog.accept())
    page.click("#restore-history")
    expect(page.locator("#status")).to_have_text("Earlier autosave restored.")
    verify_diagnostics(page)
    print("PASS: restored an earlier Crash checkpoint through the offline history picker.",flush=True)
    print("PASS: fresh offline navigation booted the player, core and stored disc and restored the checkpoint.", flush=True)
    print("PASS: released Crash disc booted with built-in BIOS, produced changing frames and restored a background checkpoint.", flush=True)


def verify_history(page, url):
    # Advance checkpoint wall time without slowing or mocking the emulated PlayStation.
    page.evaluate("() => { const real = Date.now; window.timeOffset=0; Date.now=()=>real()+window.timeOffset; }")
    for _ in range(6):
        if page.locator("#pause").inner_text() == "Resume":
            page.click("#pause")
        current = page.evaluate(counter_js)
        page.wait_for_function("("+counter_js+")() > "+str(current+8),polling=100)
        page.evaluate("window.timeOffset += 301000")
        page.click("#pause")
        expect(page.locator("#status")).to_contain_text("Progress saved")
    page.locator("#history-panel summary").click()
    times = page.locator("#history-slot option").evaluate_all("options=>options.map(o=>Number(o.dataset.time))")
    assert len(times) == 3 and all(a-b >= 300000 for a,b in zip(times,times[1:])), times
    page.select_option("#history-slot",index=2)
    previous = page.evaluate(counter_js)
    page.once("dialog",lambda d:d.accept())
    page.click("#restore-history")
    expect(page.locator("#status")).to_have_text("Earlier autosave restored.")
    assert page.evaluate(counter_js) < previous, "Historical restore did not rewind RAM"
    # Leave the player before damaging the two primary slots, so pagehide cannot repair either.
    page.goto(url.rstrip("/")+"/engine.html")
    page.evaluate("""async () => {
      const db=await new Promise(resolve=>{const r=indexedDB.open("violet-pocket-ps1");r.onsuccess=()=>resolve(r.result);});
      await new Promise((resolve,reject)=>{
        const tx=db.transaction("states","readwrite");
        const st=tx.objectStore("states");
        const req=st.openCursor();
        req.onsuccess=()=>{const c=req.result;if(!c)return;
          if(/\\/(auto|manual)$/.test(c.key)){const value=c.value;value.crc^=1;c.update(value);}
          c.continue();
        };
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
      });
      db.close();
    }""")
    page.goto(url)
    expect(page.locator("#status")).to_contain_text("Earlier autosave restored.",timeout=90000)
    expect(page.locator("#status")).to_contain_text("unreadable")
    print("PASS: three spaced recovery points, real rewind and cold recovery after both main slots were corrupted.",flush=True)


def run():
    rom = test_disc(10)
    game_id = hashlib.sha256(hashlib.sha256(rom).digest()).hexdigest()
    host = ThreadingHTTPServer(("127.0.0.1",0),functools.partial(PlayerServer,directory="site"))
    host.with_disc = False
    host.rom = rom
    host.manifest = json.dumps({"url":"test.exe","ext":"exe","id":game_id}).encode()
    threading.Thread(target=host.serve_forever,daemon=True).start()
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        if "--webkit" in sys.argv:
            browser = pw.webkit.launch()
            page = browser.new_page(**pw.devices["iPhone 13"])
        else:
            browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader","--autoplay-policy=no-user-gesture-required"])
            page = browser.new_page(viewport={"width":390,"height":844},has_touch=True,is_mobile=True)
        page.set_default_timeout(30000)
        # Capture at emission time so assertions cannot race asynchronous DevTools handles.
        page.add_init_script("""(() => {
          const prefix = "[Violet Pocket PS1] ";
          window.playerLogs = [];
          for (const level of ["debug", "info", "warn", "error"]) {
            const original = console[level].bind(console);
            console[level] = (...args) => {
              if (typeof args[0] === "string" && args[0].startsWith(prefix)) {
                window.playerLogs.push([args[0].slice(prefix.length), args[1]]);
              }
              original(...args);
            };
          }
        })();""")
        page.on("pageerror",lambda err: print("Browser error:",err,flush=True))
        page.on("console",lambda msg: print("Console:",msg.text[:400],flush=True) if msg.type in ("warning","error") else None)
        page.on("requestfailed",lambda req: print("Failed request:",req.url,req.failure,flush=True))
        try:
            url = f"http://127.0.0.1:{host.server_port}/"
            if "--bundled" in sys.argv or "--live" in sys.argv:
                verify_bundled(page, os.environ["PAGE_URL"] if "--live" in sys.argv else url, host)
                return
            page.goto(url)
            expect(page.locator("#status")).to_contain_text("awaiting upload")
            expect(page.locator("#pad")).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            host.with_disc = True
            page.reload()
            expect(page.locator("#save")).to_be_enabled(timeout=90000)
            page.wait_for_function("("+counter_js+")() >= 10",timeout=30000,polling=200)
            expect(page.locator("#auto-time")).not_to_have_text("No save yet",timeout=16000)
            page.click("#pause")
            page.click("#save")
            expect(page.locator("#status")).to_contain_text("Manual state saved")
            original = page.evaluate(counter_js)
            backup = export_backup(page, tmp)
            original_bytes = backup.read_bytes()
            bad = Path(tmp) / "bad.vps1save"
            bad.write_bytes(original_bytes[:-1] + bytes([original_bytes[-1] ^ 1]))
            page.locator("#backup-file").set_input_files(bad)
            expect(page.locator("#status")).to_contain_text("checksum failed")
            assert page.evaluate(counter_js) == original
            page.once("dialog", lambda dialog: dialog.dismiss())
            page.locator("#backup-file").set_input_files(backup)
            expect(page.locator("#import-save")).to_be_enabled()
            assert page.evaluate(counter_js) == original
            print("Actual PS1 manual checkpoint counter:",original,flush=True)
            page.click("#pause")
            page.wait_for_function("("+counter_js+")() > "+str(original+45),polling=200)
            page.click("#load")
            expect(page.locator("#status")).to_have_text("Manual state restored.")
            page.click("#pause")
            restored = page.evaluate(counter_js)
            print("Counter after manual rewind:",restored,flush=True)
            assert original <= restored < original+40, (original,restored)
            page.click("#pause")
            page.wait_for_function("("+counter_js+")() > "+str(original+150),polling=100)
            page.click("#pause")
            import_backup(page, backup)
            after_import = page.evaluate(counter_js)
            assert original <= after_import < original+45, (original, after_import)
            expect(page.locator("#pause")).to_have_text("Resume")
            match = re.search(b"VPS1CHCK(.{4})", original_bytes, re.DOTALL)
            assert match and struct.unpack("<I",match.group(1))[0] == original
            print("PASS: imported file rewound emulator RAM from over 150 counts ahead to", after_import, flush=True)
            # Save proof of a later state and hide the page while it is playing.
            page.click("#pause")
            page.wait_for_function("("+counter_js+")() > "+str(original+45),polling=200)
            page.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide'))")
            expect(page.locator("#pause")).to_have_text("Resume")
            expect(page.locator("#status")).to_contain_text("Progress saved")
            hidden = page.evaluate(counter_js)
            page.reload()
            expect(page.locator("#status")).to_contain_text("Latest autosave restored",timeout=90000)
            page.wait_for_function("("+counter_js+")() >= "+str(hidden),polling=200)
            # Simulate storage exhaustion through the browser's actual transaction path.
            other = Path(tmp) / "second.exe"
            other.write_bytes(test_disc(5000))
            page.evaluate("""() => {
              const original = IDBDatabase.prototype.transaction;
              window.undoFailure = () => { IDBDatabase.prototype.transaction = original; };
              IDBDatabase.prototype.transaction = function(stores,mode,...rest) {
                if(stores === "states" && mode === "readwrite") throw new DOMException("Storage full","QuotaExceededError");
                return original.call(this,stores,mode,...rest);
              };
            }""")
            page.locator("#file").set_input_files(other)
            expect(page.locator("#status")).to_contain_text("Game switch stopped")
            expect(page.locator("#games")).to_have_value("default")
            events = page.evaluate("window.playerLogs")
            assert any(name == "Checkpoint failed" and details["reason"] == "switch"
                       and "QuotaExceededError" in details["error"] for name, details in events), events
            page.evaluate("window.undoFailure()")
            page.locator("#file").set_input_files(other)
            expect(page.locator("#status")).to_contain_text("Playing second",timeout=90000)
            page.wait_for_function("("+counter_js+")() >= 5000",polling=200)
            page.locator("#backup-file").set_input_files(backup)
            expect(page.locator("#status")).to_contain_text("matching game")
            assert page.evaluate(counter_js) >= 5000
            expect(page.locator("#restore-history")).to_be_disabled()
            expect(page.locator("#manual-time")).to_have_text("No save yet")
            choice = page.locator("#games").input_value()
            page.click("#save")
            expect(page.locator("#status")).to_contain_text("Manual state saved")
            page.reload()
            expect(page.locator("#status")).to_have_text(re.compile("Latest (manual save|autosave) restored"),timeout=90000)
            expect(page.locator("#games")).to_have_value(choice)
            page.select_option("#games","default")
            expect(page.locator("#status")).to_contain_text("Latest autosave restored",timeout=90000)
            expect(page.locator("#manual-time")).not_to_have_text("No save yet")
            verify_history(page,url)
            page.locator("#diagnostics > summary").click()
            expect(page.locator("#diag-summary")).to_contain_text("Save import failed")
            print("PASS: default boot, real game progress, 10s autosave, manual rewind, background checkpoint, reopen, save failure, game isolation and touch layout.",flush=True)
        except Exception:
            print("Player status:",page.locator("#status").all_text_contents(),flush=True)
            print("Core display:",[f.locator("body").inner_text()[:300] for f in page.frames[1:]],flush=True)
            raise
        finally:
            browser.close()
            host.shutdown()


if __name__ == "__main__":
    run()
