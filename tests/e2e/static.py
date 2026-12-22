#!/usr/bin/env python3
"""Browser test for the static-host bundle (scripts/export-static.mjs + loading.js hardening, docs/06 §5).

  1. the exported site loads: qgis.wasm.gz is fetched with ?v=<hash>, verified against qgis.bundle.json and assembled
     from parallel Range requests (6 chunks + probe)
  2. a tampered archive is rejected: the loading page names the SHA-256 mismatch instead of failing silently

  python3 tests/e2e/static.py [--port 8136] [--timeout 300]
"""
import json, os, shutil, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
OUT = ROOT / "build/test-static"
BAD = ROOT / "build/test-static-bad"
CANVASES = "document.querySelector('#qt-shadow-container')?.shadowRoot?.querySelectorAll('canvas').length || 0"
BR = ROOT / "build/test-static-br"


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8136)
    ap.add_argument("--timeout", type=int, default=300)
    args = ap.parse_args()
    results = []
    def check(name, ok, detail=""):
        results.append((name, ok)); print(("  ✓ " if ok else "  ✗ ") + name + (f" — {detail}" if detail else ""))

    subprocess.run(["node", str(ROOT / "scripts/export-static.mjs"), "--out", str(OUT)], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
    manifest = json.loads((OUT / "qgis.bundle.json").read_text())
    entry = manifest["files"]["qgis.wasm"]
    check("manifest carries sha256Gz and version", bool(entry.get("sha256Gz")) and entry.get("version") == entry["sha256Gz"][:16], entry.get("version", ""))

    shutil.rmtree(BAD, ignore_errors=True)
    shutil.copytree(OUT, BAD)
    bad_manifest = json.loads((BAD / "qgis.bundle.json").read_text())
    bad_manifest["files"]["qgis.wasm"]["sha256Gz"] = "0" * 64
    (BAD / "qgis.bundle.json").write_text(json.dumps(bad_manifest, indent=1))

    # a static manifest that still lists the .br size from the build (the GitHub Pages export used to): the loader
    # must use the .gz size, otherwise it downloads only part of the .gz and fails the SHA-256 check
    shutil.rmtree(BR, ignore_errors=True)
    shutil.copytree(OUT, BR)
    br_manifest = json.loads((BR / "qgis.bundle.json").read_text())
    bin_manifest = json.loads((ROOT / "build/qgis/output/bin/qgis.bundle.json").read_text())
    for n in ("qgis.wasm", "qgis.data"):
        br = (bin_manifest["files"].get(n) or {}).get("br") or max(1, br_manifest["files"][n]["gz"] // 3)
        br_manifest["files"][n]["br"] = br
    (BR / "qgis.bundle.json").write_text(json.dumps(br_manifest, indent=1))

    server = subprocess.Popen(["node", str(ROOT / "scripts/serve.mjs"), "--port", str(args.port), "--dir", os.path.relpath(OUT, ROOT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    bad_server = subprocess.Popen(["node", str(ROOT / "scripts/serve.mjs"), "--port", str(args.port + 1), "--dir", os.path.relpath(BAD, ROOT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    br_server = subprocess.Popen(["node", str(ROOT / "scripts/serve.mjs"), "--port", str(args.port + 2), "--dir", os.path.relpath(BR, ROOT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    time.sleep(1.5)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME, headless=True, args=["--use-angle=swiftshader", "--use-gl=angle", "--enable-unsafe-swiftshader", "--no-sandbox", "--disable-dev-shm-usage"])
            page = browser.new_context(viewport={"width": 1200, "height": 800}).new_page()
            page.on("pageerror", lambda e: results.append(("pageerror", False)))
            page.goto(f"http://127.0.0.1:{args.port}/index.html", wait_until="domcontentloaded")
            page.wait_for_function(f"() => ({CANVASES}) > 0 || window.qgisStatus === 'exited'", timeout=args.timeout * 1000)
            check("static bundle loads", page.evaluate("window.qgisStatus") == "loaded")
            urls = page.evaluate("performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('qgis.wasm.gz'))")
            check("qgis.wasm.gz is requested with ?v=", any("?v=" + entry["version"] in u for u in urls), urls[:1])
            check("qgis.wasm.gz arrives in parallel Range requests", len(urls) >= 7, f"{len(urls)} requests")
            stats = page.evaluate("window.qgisLoadStats.files['qgis.wasm']")
            check("bytes counted match the manifest", stats["wire"] == entry["gz"] and stats["loaded"] == entry["size"], f"wire={stats['wire']}")
            manifest_urls = page.evaluate("performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('qgis.bundle.json'))")
            check("the manifest is fetched cache-busted (a cached manifest cannot verify new files)", any("?t=" in u for u in manifest_urls), manifest_urls[:2])

            # throttled: the progress must move while qgis.wasm downloads (chunks report bytes as they arrive, not per chunk)
            page3 = browser.new_context(viewport={"width": 1200, "height": 800}).new_page()
            cdp = page3.context.new_cdp_session(page3)
            cdp.send("Network.enable")
            cdp.send("Network.emulateNetworkConditions", {"offline": False, "latency": 20, "downloadThroughput": 4 * 1024 * 1024, "uploadThroughput": 1024 * 1024})
            page3.goto(f"http://127.0.0.1:{args.port}/index.html", wait_until="domcontentloaded")
            mids, seen, speed = 0, [], []
            for _ in range(80):
                s = page3.evaluate("window.qgisLoadStats?.files?.['qgis.wasm']?.loaded || 0")
                seen.append(s)
                if 5_000_000 < s < 125_000_000: mids += 1
                t = page3.evaluate("document.querySelector('#ld-speed')?.textContent || ''")
                if t: speed.append(t)
                if page3.evaluate("window.qgisStatus === 'loaded'"): break
                page3.wait_for_timeout(250)
            check("progress moves while qgis.wasm downloads", mids >= 3, f"{mids} intermediate samples, max {max(seen) if seen else 0}")
            check("the speed label shows expanded and wire rates", bool(speed) and "wire" in speed[0], ", ".join(speed[:3]))

            page2 = browser.new_context(viewport={"width": 1200, "height": 800}).new_page()
            page2.goto(f"http://127.0.0.1:{args.port + 1}/index.html", wait_until="domcontentloaded")
            page2.wait_for_function("() => (document.querySelector('#loading')?.innerText || '').includes('SHA-256')", timeout=60000)
            text = page2.evaluate("document.querySelector('#loading').innerText")
            check("a tampered archive is rejected with a SHA-256 message", "SHA-256 mismatch" in text, text[:120].replace("\n", " / "))

            page4 = browser.new_context(viewport={"width": 1200, "height": 800}).new_page()
            page4.goto(f"http://127.0.0.1:{args.port + 2}/index.html", wait_until="domcontentloaded")
            page4.wait_for_function(f"() => ({CANVASES}) > 0 || window.qgisStatus === 'exited'", timeout=args.timeout * 1000)
            check("a static manifest that still lists the .br size loads (.gz size used)", page4.evaluate("window.qgisStatus") == "loaded")
            st4 = page4.evaluate("window.qgisLoadStats.files['qgis.wasm']")
            check("the counted wire bytes are the .gz size, not the .br size", st4["wire"] == entry["gz"] and st4["loaded"] == entry["size"], f"wire={st4['wire']} br={br_manifest['files']['qgis.wasm']['br']} gz={entry['gz']}")
            browser.close()
    finally:
        server.terminate(); bad_server.terminate(); br_server.terminate()
    failed = [n for n, ok in results if not ok]
    print("OK" if not failed else f"FAILED: {failed}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
