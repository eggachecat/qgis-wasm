#!/usr/bin/env python3
"""Browser test for public dataset import (web/shell/datasets.js, the `import_url` page tool).

  1. GitHub / GitLab / gist page URLs are turned into the raw file URL
  2. a small GeoJSON is imported: downloaded, added as a layer, zoomed to, and reproduced by view_link
  3. a dataset imported with stream=always is mounted read-only instead of copied into the wasm heap
  4. a repository page is refused with a hint, not downloaded as HTML

  python3 tests/e2e/import.py [--port 8123] [--data-port 8134] [--timeout 300]
"""
import argparse, json, os, subprocess, sys, tempfile, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CANVASES = "document.querySelector('#qt-shadow-container')?.shadowRoot?.querySelectorAll('canvas').length || 0"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=str(ROOT / "build/qgis/output/bin"))
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--data-port", type=int, default=8134)
    ap.add_argument("--timeout", type=int, default=300)
    args = ap.parse_args()

    server = subprocess.Popen(["node", str(ROOT / "scripts/serve.mjs"), "--port", str(args.port), "--dir", os.path.relpath(args.dir, ROOT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    data = subprocess.Popen(["node", str(ROOT / "scripts/serve.mjs"), "--port", str(args.data_port), "--dir", os.path.relpath(ROOT / "tests/data", ROOT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    # a dataset above the 16 MB streaming threshold: generated once, served from a temporary directory
    bigdir = tempfile.mkdtemp(prefix="qgis-big-")
    with open(os.path.join(bigdir, "big.geojson"), "w") as f:
        f.write('{"type":"FeatureCollection","features":[')
        for i in range(220000):
            if i: f.write(",")
            f.write('{"type":"Feature","properties":{"id":%d},"geometry":{"type":"Point","coordinates":[%f,%f]}}' % (i, (i % 360) - 180 + 0.001, ((i * 7) % 170) - 85 + 0.001))
        f.write("]}")
    big_size = os.path.getsize(os.path.join(bigdir, "big.geojson"))
    big = subprocess.Popen(["node", str(ROOT / "scripts/serve.mjs"), "--port", str(args.data_port + 1), "--dir", bigdir], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    time.sleep(1.5)
    results = []
    def check(name, ok, detail=""):
        results.append((name, ok)); print(("  ✓ " if ok else "  ✗ ") + name + (f" — {detail}" if detail else ""))
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME, headless=True, args=["--use-angle=swiftshader", "--use-gl=angle", "--enable-unsafe-swiftshader", "--no-sandbox", "--disable-dev-shm-usage"])
            page = browser.new_context(viewport={"width": 1400, "height": 900}).new_page()
            page.on("pageerror", lambda e: results.append(("pageerror", False)))
            page.goto(f"http://127.0.0.1:{args.port}/index.html", wait_until="domcontentloaded")
            page.wait_for_function(f"() => ({CANVASES}) > 0 || window.qgisStatus === 'exited'", timeout=args.timeout * 1000)
            page.wait_for_timeout(1500)

            norm = page.evaluate("""() => ({
              gh: window.qgisDatasets.normalize('https://github.com/datasets/geo-countries/blob/master/data/countries.geojson'),
              ghraw: window.qgisDatasets.normalize('https://github.com/datasets/geo-countries/raw/master/data/countries.geojson'),
              gl: window.qgisDatasets.normalize('https://gitlab.com/group/proj/-/blob/main/data/x.geojson'),
              gist: window.qgisDatasets.normalize('https://gist.github.com/user/abc123'),
              hint: window.qgisDatasets.hint('https://github.com/datasets/geo-countries')
            })""")
            check("GitHub file page → raw.githubusercontent", norm["gh"] == "https://raw.githubusercontent.com/datasets/geo-countries/master/data/countries.geojson", norm["gh"])
            check("GitHub /raw/ page → raw.githubusercontent", norm["ghraw"] == "https://raw.githubusercontent.com/datasets/geo-countries/master/data/countries.geojson")
            check("GitLab blob page → raw", norm["gl"] == "https://gitlab.com/group/proj/-/raw/main/data/x.geojson", norm["gl"])
            check("gist page → raw", norm["gist"] == "https://gist.githubusercontent.com/user/abc123/raw", norm["gist"])
            check("repository page gets a hint", "repository page" in norm["hint"])

            url = f"http://127.0.0.1:{args.data_port}/city_regions.geojson"
            r = page.evaluate("async (u) => await window.qgis.call('import_url', { url: u })", url)
            check("small GeoJSON imported as a layer", bool(r.get("layers")) and r["layers"][0].get("featureCount", 0) > 0, json.dumps(r.get("layers", [])[:1])[:120])
            check("it was downloaded, not streamed", r.get("streamed") is False and r.get("path", "").startswith("/home/web_user/imports/"), r.get("path", ""))
            link = page.evaluate("async () => await window.qgis.call('view_link', {})")
            check("view_link reproduces the imported layer", "add=" in (link.get("url") or "") and url.replace(":", "%3A").replace("/", "%2F") in (link.get("url") or ""), (link.get("url") or "")[:140])

            r2 = page.evaluate("async (u) => await window.qgis.call('import_url', { url: u, stream: 'always' })", url)
            check("stream=always mounts the file read-only", r2.get("streamed") is True and r2.get("path", "").startswith("/cloud/url-"), r2.get("path", ""))
            check("the streamed layer has its features", bool(r2.get("layers")) and r2["layers"][0].get("featureCount", 0) > 0, json.dumps(r2.get("layers", [])[:1])[:120])
            internal = page.evaluate("window.qgisCloud.list().map((m) => m.name)")
            check("the internal mount is not offered as a cloud storage", not any(n.startswith("url-") for n in internal), str(internal))
            csv = page.evaluate("async (u) => await window.qgis.call('import_url', { url: u })", f"http://127.0.0.1:{args.data_port}/points.csv")
            csv_layer = (csv.get("layers") or [{}])[0]
            check("CSV with lon/lat columns becomes a point layer", csv_layer.get("geometry") == "Point" and csv_layer.get("featureCount") == 3 and csv_layer.get("crs") == "EPSG:4326", json.dumps(csv_layer)[:120])

            err = page.evaluate("""async () => { try { await window.qgis.call('import_url', { url: 'https://github.com/datasets/geo-countries' }); return 'no error'; } catch (e) { return String(e.message || e); } }""")
            check("a repository page is refused with a hint", "repository page" in err, err[:100])

            big_r = page.evaluate("async (u) => await window.qgis.call('import_url', { url: u, zoom: false })", f"http://127.0.0.1:{args.data_port + 1}/big.geojson")
            check("a dataset over 16 MB is streamed automatically", big_r.get("streamed") is True and big_r.get("path", "").startswith("/cloud/url-"), f"{big_size >> 20} MB → {big_r.get('path', '')}")
            check("the streamed dataset has its features", bool(big_r.get("layers")) and big_r["layers"][0].get("featureCount", 0) > 100000, json.dumps(big_r.get("layers", [])[:1])[:100])

            # a shared view link with an add=<url> goes through import_url too (normalisation + streaming)
            page3 = browser.new_context(viewport={"width": 1200, "height": 800}).new_page()
            page3.goto(f"http://127.0.0.1:{args.port}/index.html?add={url}", wait_until="domcontentloaded")
            page3.wait_for_function(f"() => ({CANVASES}) > 0 || window.qgisStatus === 'exited'", timeout=args.timeout * 1000)
            page3.wait_for_function("async () => { const l = await window.qgis.call('layers_list'); return l.some((x) => (x.source || '').includes('city_regions')); }", timeout=60000)
            check("?add=<url> imports through import_url", True, "layer present")

            browser.close()
    finally:
        server.terminate(); data.terminate(); big.terminate()
    failed = [n for n, ok in results if not ok]
    print("OK" if not failed else f"FAILED: {failed}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
