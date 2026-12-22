#!/usr/bin/env python3
"""Browser test for the memory tools of the bridge and the page's OOM recovery (docs/02 §2.7).

  1. `memory_stats` reports the shared 4 GiB WebAssembly heap, the allocator's commit/peak and the render thread cap
  2. `memory_purge` returns the readings before and after
  3. a render error of the "Insufficient memory for image W×H" kind makes memory.js purge the caches and the
     workspace show its memory bar; a cached-clear event is announced
  4. the page keeps working afterwards

  python3 tests/e2e/memory.py [--port 8123] [--timeout 300]
"""
import argparse, json, os, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CANVASES = "document.querySelector('#qt-shadow-container')?.shadowRoot?.querySelectorAll('canvas').length || 0"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=str(ROOT / "build/qgis/output/bin"))
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--timeout", type=int, default=300)
    ap.add_argument("--keep", action="store_true")
    args = ap.parse_args()

    server = subprocess.Popen(["node", str(ROOT / "scripts/serve.mjs"), "--port", str(args.port), "--dir", os.path.relpath(args.dir, ROOT)],
                              cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    time.sleep(1.0)
    results = []
    def check(name, ok, detail=""):
        results.append((name, ok)); print(("  ✓ " if ok else "  ✗ ") + name + (f" — {detail}" if detail else ""))
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME, headless=not args.keep, args=[
                "--use-angle=swiftshader", "--use-gl=angle", "--enable-unsafe-swiftshader", "--no-sandbox", "--disable-dev-shm-usage"])
            page = browser.new_context(viewport={"width": 1400, "height": 900}).new_page()
            page.on("pageerror", lambda e: results.append(("pageerror", False)))
            page.goto(f"http://127.0.0.1:{args.port}/index.html", wait_until="domcontentloaded")
            page.wait_for_function(f"() => ({CANVASES}) > 0 || window.qgisStatus === 'exited'", timeout=args.timeout * 1000)
            page.wait_for_timeout(2000)

            st = page.evaluate("async () => await window.qgis.call('memory_stats', {})")
            check("memory_stats reports the 4 GiB wasm heap", 512 * 1048576 <= st["heapBytes"] <= 4 * 1024 ** 3 and st["heapLimitBytes"] == 4 * 1024 ** 3,
                  f"heap={st['heapBytes'] >> 20} MB, limit={st['heapLimitBytes'] >> 30} GiB")
            check("allocator commit/peak are present", st["commitBytes"] > 0 and st["peakCommitBytes"] >= st["commitBytes"],
                  f"commit={st['commitBytes'] >> 20} MB, peak={st['peakCommitBytes'] >> 20} MB")
            check("render threads are capped (≤ 8)", 1 <= st["maxThreads"] <= 8 and 1 <= st["threadPoolMax"] <= 8,
                  f"maxThreads={st['maxThreads']}, threadPool={st['threadPoolMax']}, ideal={st['idealThreads']}")

            purge = page.evaluate("async () => await window.qgis.call('memory_purge', {})")
            check("memory_purge returns before/after readings", "before" in purge and "after" in purge and isinstance(purge.get("freedBytes"), (int, float)),
                  f"freed={purge.get('freedBytes', 0) >> 20} MB")

            # how the page reacts to an out-of-memory render error: memory.js purges and tells the workspace
            page.evaluate("""() => { window.__mem = []; window.addEventListener('qgis-memory', (e) => window.__mem.push(e.detail)); }""")
            page.evaluate("""() => window.qgisInstance.qgisBridgeEvent('render.error', JSON.stringify({ error: 'Insufficient memory for image 4096x4096', layer: 'test', name: 'Test layer' }))""")
            deadline = time.time() + 15
            banner = ""
            while time.time() < deadline:
                banner = page.evaluate("document.querySelector('.ws-mem')?.textContent || ''")
                if banner: break
                page.wait_for_timeout(500)
            check("out-of-memory message shows the memory bar", "ran out of WebAssembly memory" in banner, banner[:90])
            phases = page.evaluate("window.__mem.map((d) => d.phase)")
            check("memory.js purged and announced it", "oom" in phases and any(x in phases for x in ("purged", "purge-skipped")), str(phases))

            stats = page.evaluate("window.qgisMemory && window.qgisMemory.stats()")
            check("window.qgisMemory exposes the readings", bool(stats and stats.get("heapLimitBytes") == 4 * 1024 ** 3))

            # the pressure metric is what is in use (allocator commit), not the wasm heap reservation: an XYZ raster layer
            # grows the reservation (it never shrinks) while only a fraction of it is used — that must not raise a warning
            fresh = page.evaluate("async () => await window.qgisMemory.refresh()")
            used = page.evaluate("window.qgisMemory.usedBytes()")
            check("memory pressure is measured in use, not on the reserved heap", used == fresh["commitBytes"] and used <= fresh["heapBytes"],
                  f"used={used >> 20} MB, commit={fresh['commitBytes'] >> 20} MB, heap reserved={fresh['heapBytes'] >> 20} MB")

            # the warning threshold is the in-use bytes: a reservation close to 4 GiB with little in use is no warning,
            # while the same reservation with 90 % in use warns (fake memory_stats)
            page.evaluate("""() => {
              window.__low = []; window.addEventListener('qgis-memory', (e) => { if (e.detail.phase === 'low') window.__low.push(e.detail); });
              window.__origCall = window.qgis.call.bind(window.qgis); window.__fakeCommit = 0.4 * 1024 ** 3;
              window.qgis.call = async (tool, params) => {
                if (tool === 'memory_stats') return { heapBytes: 3.95 * 1024 ** 3, commitBytes: window.__fakeCommit, peakCommitBytes: window.__fakeCommit, heapLimitBytes: 4 * 1024 ** 3, gdalsCacheBytes: 0 };
                return window.__origCall(tool, params);
              };
            }""")
            page.evaluate("async () => await window.qgisMemory.refresh()")
            page.wait_for_timeout(300)
            quiet = page.evaluate("window.__low.length")
            check("a nearly full reservation with little in use does not warn", quiet == 0, f"{quiet} warning(s) at 0.4/3.95 GiB")
            page.evaluate("() => { window.__fakeCommit = 3.6 * 1024 ** 3; }")
            page.evaluate("async () => await window.qgisMemory.refresh()")
            page.wait_for_timeout(300)
            warned = page.evaluate("window.__low.length")
            check("90 % in use does warn", warned == 1, f"{warned} warning(s) at 3.6/3.95 GiB")
            page.evaluate("() => { window.qgis.call = window.__origCall; }")

            # a low-memory bar's "Clear caches" button must do something visible and (when the pressure is gone) clear the bar
            page.evaluate("""() => {
              window.__ui = []; const call = window.qgis.call.bind(window.qgis);
              window.qgis.call = async (tool, params) => { if (tool === 'ui_message') { window.__ui.push(params); return true; } return call(tool, params); };
              window.dispatchEvent(new CustomEvent('qgis-memory', { detail: { phase: 'low', used: 3.6 * 1024 ** 3, limit: 4 * 1024 ** 3, heapBytes: 3.9 * 1024 ** 3 } }));
            }""")
            page.wait_for_timeout(400)
            page.locator('.ws-mem[data-phase="low"] button', has_text='Clear caches').click()
            page.wait_for_timeout(1500)
            msgs = page.evaluate("window.__ui.map((m) => (m.title || '') + ': ' + (m.text || ''))")
            check("Clear caches reports what happened", any('Caches cleared' in m for m in msgs), str(msgs)[:120])
            check("the low-memory bar goes away once the pressure is gone", page.evaluate("!document.querySelector('.ws-mem[data-phase=low]')"))
            check("page still responsive", page.evaluate("window.qgisStatus") == "loaded" and page.evaluate(CANVASES) > 0)

            browser.close()
    finally:
        server.terminate()
    failed = [n for n, ok in results if not ok]
    print("OK" if not failed else f"FAILED: {failed}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
