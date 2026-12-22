#!/usr/bin/env python3
"""Browser test for basemaps (preset + basemaps_list / basemaps_use), including the OpenFreeMap vector-tile basemap.

  1. the default preset lists the raster XYZ basemaps and OpenFreeMap Liberty (type vectortile, styleUrl, zmax 14)
  2. adding OpenFreeMap Liberty works when its style is reachable: a valid vector-tile layer at the bottom, rendered
     from QGIS' own Mapbox GL style conversion (the style and tiles are fetched with the page's sync-XHR helper —
     QgsBlockingNetworkRequest deadlocks the wasm event loop)
  3. the rest of the basemap list still works (adding a raster XYZ basemap)

  python3 tests/e2e/basemaps.py [--port 8123] [--timeout 300]
"""
import argparse, json, os, subprocess, sys, time, urllib.request, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")


def reachable(url, timeout=8):
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0 Safari/537.36"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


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
            page = browser.new_context(viewport={"width": 1400, "height": 900}).new_page()
            page.on("pageerror", lambda e: results.append(("pageerror", False)))
            page.goto(f"http://127.0.0.1:{args.port}/index.html", wait_until="domcontentloaded")
            page.wait_for_function("() => window.qgisStatus === 'loaded' || window.qgisStatus === 'exited'", timeout=args.timeout * 1000)
            page.wait_for_timeout(1200)
            basemaps = page.evaluate("async () => await window.qgis.call('basemaps_list', {})")
            names = [b["name"] for b in basemaps]
            check("the preset lists raster XYZ basemaps", any(b["name"] == "OpenStreetMap" and b.get("type") == "xyz" for b in basemaps), ", ".join(names))
            ofm = next((b for b in basemaps if b["name"] == "OpenFreeMap Liberty"), None)
            check("the default preset offers OpenFreeMap Liberty as a vector-tile basemap",
                  bool(ofm) and ofm.get("type") == "vectortile" and "openfreemap" in (ofm.get("styleUrl") or "") and ofm.get("zmax") == 14,
                  json.dumps(ofm)[:160] if ofm else "missing")

            style_url = (ofm or {}).get("styleUrl", "")
            if style_url and reachable(style_url):
                r = page.evaluate("""async () => { try { return await window.qgis.call('basemaps_use', { name: 'OpenFreeMap Liberty' }); } catch (e) { return { error: String(e && e.message || e) }; } }""")
                check("OpenFreeMap Liberty is added as a valid vector-tile layer at the bottom",
                      not r.get("error") and r.get("type") == "vector-tile" and r.get("provider") == "xyzvectortiles" and r.get("valid") is True,
                      json.dumps({k: r.get(k) for k in ("name", "type", "provider", "valid", "error")})[:200])
                layers = page.evaluate("async () => await window.qgis.call('layers_list', {})")
                check("the layer is in the project", any(l["name"] == "OpenFreeMap Liberty" for l in layers), str([l["name"] for l in layers]))
                vlink = page.evaluate("async () => await window.qgis.call('view_link', {})")
                check("view_link reproduces the vector basemap by name", (vlink.get("spec") or {}).get("basemap") == "OpenFreeMap Liberty", json.dumps((vlink.get("spec") or {}).get("add", []))[:100])
            else:
                print("  - skipped the OpenFreeMap add: tiles.openfreemap.org is not reachable from this machine")

            r2 = page.evaluate("""async () => { try { return await window.qgis.call('basemaps_use', { name: 'OpenStreetMap' }); } catch (e) { return { error: String(e && e.message || e) }; } }""")
            check("raster XYZ basemaps still work", not r2.get("error") and r2.get("provider") == "wms" and r2.get("valid") is True, json.dumps({k: r2.get(k) for k in ("name", "provider", "valid", "error")})[:160])

            page.wait_for_timeout(800)
            page.click('.ws-tool[data-menu=data]')
            page.wait_for_timeout(800)
            labels = page.evaluate("[...document.querySelectorAll('.ws-menu .ws-menu-label')].map((e) => e.textContent)")
            check("the workspace Data menu lists the basemaps", any("OpenFreeMap Liberty" in l for l in labels) and any("OpenStreetMap" in l for l in labels), str(labels)[:180])
            browser.close()
    finally:
        server.terminate()
    failed = [n for n, ok in results if not ok]
    print("OK" if not failed else f"FAILED: {failed}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
