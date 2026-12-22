#!/usr/bin/env python3
"""Browser test for the showcase project (web/shell/demo/atlas.qgs, published as /demo/atlas.qgs).

  1. `?open=<absolute url>` downloads the project and opens it: the "World Atlas" title, three vector layers and the
     OpenFreeMap Liberty vector-tile basemap at the bottom
  2. the styling is in the project file: a categorized country renderer whose fills are transparent and whose borders
     carry the colours (the basemap supplies the labels), project CRS EPSG:3857
  3. the layer style tools see the same style in the running application

  python3 tests/e2e/atlas.py [--port 8123] [--timeout 300]
"""
import argparse, json, os, subprocess, sys, time, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CANVASES = "document.querySelector('#qt-shadow-container')?.shadowRoot?.querySelectorAll('canvas').length || 0"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--timeout", type=int, default=300)
    args = ap.parse_args()
    server = subprocess.Popen(["node", str(ROOT / "scripts/serve.mjs"), "--port", str(args.port), "--dir", "build/qgis/output/bin"], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    time.sleep(1.5)
    results = []
    def check(name, ok, detail=""):
        results.append((name, ok)); print(("  ✓ " if ok else "  ✗ ") + name + (f" — {detail}" if detail else ""))
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME, headless=True, args=["--use-angle=swiftshader", "--use-gl=angle", "--enable-unsafe-swiftshader", "--no-sandbox", "--disable-dev-shm-usage"])
            page = browser.new_context(viewport={"width": 1600, "height": 950}).new_page()
            page.on("pageerror", lambda e: results.append(("pageerror", False)))
            url = f"http://127.0.0.1:{args.port}/demo/atlas.qgs"
            page.goto(f"http://127.0.0.1:{args.port}/?open={url.replace(':', '%3A').replace('/', '%2F')}", wait_until="domcontentloaded")
            page.wait_for_function("() => window.qgisStatus === 'loaded'", timeout=args.timeout * 1000)
            page.wait_for_function("() => (window.qgisLoading?.holds ?? 0) === 0", timeout=120000)
            page.wait_for_timeout(1200)
            info = page.evaluate("async () => await window.qgis.call('project_info', {})")
            check("the project opens from its URL", "World Atlas" in (info.get("title") or ""), info.get("title"))
            layers = page.evaluate("async () => await window.qgis.call('layers_list', {})")
            check("its three vector layers and the basemap are there", [l["name"] for l in layers] == ["States / provinces", "Countries", "Disputed borders", "OpenFreeMap Liberty"], str([l["name"] for l in layers]))
            bm = next((l for l in layers if l["name"] == "OpenFreeMap Liberty"), {})
            check("OpenFreeMap Liberty is a valid vector-tile basemap at the bottom", bm.get("type") == "vector-tile" and bm.get("provider") == "xyzvectortiles" and bm.get("valid") is True, str({k: bm.get(k) for k in ("type", "provider", "valid")}))
            st = page.evaluate("async () => await window.qgis.call('layer_style_get', { layer: 'Countries' })")
            rnd = st.get("renderer", {})
            check("countries use a categorized colour renderer", rnd.get("type") == "categorized" and len(rnd.get("categories", [])) > 100, f"{rnd.get('type')} / {len(rnd.get('categories', []))} categories")
            lab = st.get("labels", {})
            check("the countries layer's own labels are off (the basemap supplies labels)", lab.get("enabled") is False)
            xml = page.evaluate("""() => { const p = '/home/web_user/downloads/atlas.qgs'; try { return window.qgisInstance.FS.readFile(p, { encoding: 'utf8' }); } catch (e) { return ''; } }""")
            nofill = xml.count('<Option name="style" type="QString" value="no"/>')
            check("countries are transparent fills with coloured borders (not solid fill)", nofill >= 200 and 'name="outline_color"' in xml, f"{nofill} no-fill styles")
            check("the map is in the basemap's native EPSG:3857 (no vector-tile seams)", info.get("crs") == "EPSG:3857", str(info.get("crs")))
            browser.close()
    finally:
        server.terminate()
    failed = [n for n, ok in results if not ok]
    print("OK" if not failed else f"FAILED: {failed}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
