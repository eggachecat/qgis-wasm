#!/usr/bin/env python3
"""Browser test for the workspace Showcase view (web/shell/showcase.js).

Everything here is the page layer around the QGIS bridge; no QGIS C++ code is involved:
  1. ?showcase=processing opens the view in the workspace; the Processing toolbox lists the native algorithms
  2. the terrain / market-white-space case cards add styled Processing results
  3. the generic algorithm form runs native:buffer and adds its result
  4. Data: table filter, expression evaluation/selection, field calculator, GeoPackage export/download
  5. Print: page-layer poster preview + PDF, and a two-page Atlas PDF; the QGIS canvas extent is restored
  6. Python and Tour tabs show their controls; the QGIS-native layout/attribute actions remain reachable
  7. QGIS Hub tab: the bundled community projects load through download + project_open, and ?hub=<id> is a
     shareable direct link (the wildfire project triggers QGIS' native Temporal Controller action)

  python3 tests/e2e/showcase.py [--port 8123] [--timeout 300]
"""
import argparse, json, os, pathlib, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CANVASES = "document.querySelector('#qt-shadow-container')?.shadowRoot?.querySelectorAll('canvas').length || 0"

def call(page, tool, params=None):
    return page.evaluate("async ([t, p]) => window.qgis.call(t, p)", [tool, params or {}])

def pdf_count(data):
    m = re.search(rb"/Count\s+(\d+)", data)
    return int(m.group(1)) if m else None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--timeout", type=int, default=300)
    args = ap.parse_args()
    server = subprocess.Popen(["node", str(ROOT / "scripts/serve.mjs"), "--port", str(args.port), "--dir", "build/qgis/output/bin"], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    time.sleep(1.2)
    results, errors = [], []
    def check(name, ok, detail=""):
        results.append((name, ok)); print(("  ✓ " if ok else "  ✗ ") + name + (f" — {detail}" if detail else ""))
    def wait_recipe(page, rid, timeout=180):
        card = page.locator(f'.sc-recipe[data-recipe="{rid}"]')
        card.locator("button").click()
        deadline, status = time.time() + timeout, ""
        while time.time() < deadline:
            status = card.locator(".sc-status").inner_text()
            if status and not status.startswith("Running"):
                return status
            page.wait_for_timeout(400)
        return status
    def layer_names(page):
        return [l["name"] for l in call(page, "layers_list")]

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME, headless=True, args=["--use-angle=swiftshader", "--use-gl=angle", "--enable-unsafe-swiftshader", "--no-sandbox", "--disable-dev-shm-usage"])
            context = browser.new_context(viewport={"width": 1600, "height": 950}, accept_downloads=True)
            page = context.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(f"http://127.0.0.1:{args.port}/?open=/qgis/share/demo/world.qgs&showcase=processing", wait_until="domcontentloaded")
            page.wait_for_function("() => window.qgisStatus === 'loaded'", timeout=args.timeout * 1000)
            page.wait_for_function("() => document.getElementById('loading')?.classList.contains('hidden')", timeout=60000)
            page.wait_for_selector(".sc-alg", state="visible", timeout=60000)
            tools = page.evaluate("() => [...document.querySelectorAll('.ws-tools .ws-tool')].map(b => b.title)")
            check("?showcase=processing opens the Showcase view in the workspace", page.evaluate("() => window.qgisWorkspace.view") == "showcase" and "Showcase: Processing, data, print, Python" in tools, json.dumps(tools[-4:]))
            check("the Processing toolbox lists the native algorithms", "370" in page.locator(".sc-alg-count").inner_text(), page.locator(".sc-alg-count").inner_text())

            # ---- case cards (local sample data)
            st = wait_recipe(page, "terrain")
            names = layer_names(page)
            check("terrain card: hillshade and slope added", "Hillshade" in st and "Showcase · Terrain / Hillshade" in names and "Showcase · Terrain / Slope" in names, st)
            st = wait_recipe(page, "whitespace")
            names = layer_names(page)
            check("white-space card: cities, 75 km coverage and gaps added", "uncovered" in st and "Showcase · Catchments / Market white space (>75 km)" in names and "Showcase · Catchments / 75 km coverage" in names, st)

            # ---- generic algorithm form
            page.fill(".sc-alg-search", "buffer")
            page.wait_for_timeout(200)
            page.click('.sc-alg[data-alg="native:buffer"]')
            page.wait_for_selector(".sc-run-alg", timeout=30000)
            page.click(".sc-run-alg")
            page.wait_for_selector(".sc-result-layer", timeout=60000)
            check("generic form: native:buffer runs and adds a layer", page.locator(".sc-result-layer").count() == 1 and "Buffered" in page.locator(".sc-result-layer").first.inner_text())

            # ---- Python tab controls (the runtime itself is covered by features.py; it needs the Pyodide CDN)
            page.click('.sc-tab[data-tab="python"]')
            page.wait_for_selector('.sc-code', state="visible", timeout=30000)
            check("Python tab shows the console, examples and plugin controls", page.locator(".sc-py-run").count() == 1 and page.locator(".sc-py-example option").count() >= 4 and page.locator(".sc-plugin-list").count() == 1 and page.locator(".sc-plugin-source").count() == 1)

            # ---- data workbench
            page.click('.sc-tab[data-tab="data"]')
            page.wait_for_selector('.sc-pane[data-pane="data"] .sc-data-table table', state="visible", timeout=60000)
            val = page.evaluate("() => [...document.querySelectorAll('.sc-data-layer option')].find(o => o.textContent.startsWith('Countries ('))?.value")
            page.select_option(".sc-data-layer", value=val)
            page.wait_for_timeout(500)
            rows0 = page.locator(".sc-data-table tbody tr").count()
            page.fill(".sc-data-expr", '"NAME" = \'Norway\'')
            page.locator(".sc-pane[data-pane='data'] button", has_text="Filter table").click()
            page.wait_for_timeout(500)
            check("data table lists features and filters on an expression", rows0 == 40 and page.locator(".sc-data-table tbody tr").count() == 1 and "Norway" in page.locator(".sc-data-table tbody").inner_text(), f"initial {rows0} rows")
            page.fill(".sc-data-expr", "1 + 1")
            page.locator(".sc-pane[data-pane='data'] button", has_text="Evaluate").click()
            page.wait_for_function("() => document.querySelector('.sc-pane[data-pane=\"data\"] .sc-output')?.textContent.trim() === '2'", timeout=20000)
            check("expression evaluation returns 2", True)
            page.fill(".sc-data-expr", '"NAME" = \'Norway\'')
            page.locator(".sc-pane[data-pane='data'] button", has_text="Select on map").click()
            page.wait_for_function("() => [...document.querySelectorAll('.sc-pane[data-pane=\"data\"] .sc-status')].some(e => e.innerText.includes('Selected 1'))", timeout=20000)
            check("select on map uses layer_select", True)
            page.fill(".sc-field-name", "name_copy")
            page.select_option(".sc-field-type", label="String")
            page.fill(".sc-field-formula", '"NAME"')
            page.locator(".sc-pane[data-pane='data'] button", has_text="Add calculated field").click()
            page.wait_for_function("() => [...document.querySelectorAll('.sc-data-layer option')].some(o => o.textContent.startsWith('Calculated'))", timeout=30000)
            check("field calculator adds a new layer through Processing", True, page.locator(".sc-data-layer").input_value())
            page.locator(".sc-pane[data-pane='data'] button", has_text="Save as GeoPackage").click()
            page.wait_for_function("() => [...document.querySelectorAll('.sc-pane[data-pane=\"data\"] .sc-status')].some(e => e.innerText.startsWith('Saved '))", timeout=60000)
            with page.expect_download(timeout=30000) as dl:
                page.locator(".sc-pane[data-pane='data'] button", has_text="Download .gpkg").click()
            gpkg = pathlib.Path(dl.value.path()).read_bytes()
            check("GeoPackage export downloads a SQLite file", gpkg.startswith(b"SQLite format 3"), f"{len(gpkg)} bytes")

            # ---- print studio
            page.click('.sc-tab[data-tab="print"]')
            page.wait_for_selector(".sc-print-title", state="visible", timeout=30000)
            page.wait_for_timeout(400)
            check("print studio found the project title and layers", "World" in page.locator(".sc-print-title").input_value() and page.locator(".sc-print-format option").count() == 3 and page.locator(".sc-atlas-layer option").count() >= 1, page.locator(".sc-print-title").input_value())
            page.click(".sc-print-preview")
            page.wait_for_function("() => { const i = document.querySelector('.sc-print-preview-host img'); return i && i.complete && i.naturalWidth > 300; }", timeout=90000)
            preview_width = page.evaluate("() => document.querySelector('.sc-print-preview-host img').naturalWidth")
            check("poster preview renders the QGIS map", True, f"{preview_width} px")
            with page.expect_download(timeout=90000) as dl:
                page.click(".sc-print-pdf")
            poster = pathlib.Path(dl.value.path()).read_bytes()
            check("poster PDF downloads and has one page", poster.startswith(b"%PDF-1.4") and pdf_count(poster) == 1 and b"%%EOF" in poster, f"{len(poster)} bytes")
            before = call(page, "canvas_extent")
            val = page.evaluate("() => [...document.querySelectorAll('.sc-atlas-layer option')].find(o => o.textContent.startsWith('Countries ('))?.value")
            page.select_option(".sc-atlas-layer", value=val)
            page.wait_for_timeout(250)
            page.select_option(".sc-atlas-field", "NAME")
            page.fill(".sc-atlas-max", "2")
            with page.expect_download(timeout=180000) as dl:
                page.click(".sc-atlas-pdf")
            atlas = pathlib.Path(dl.value.path()).read_bytes()
            after = call(page, "canvas_extent")
            check("Atlas PDF downloads two feature pages", atlas.startswith(b"%PDF-1.4") and pdf_count(atlas) == 2 and b"%%EOF" in atlas, f"{len(atlas)} bytes")
            check("the QGIS canvas extent is restored after the atlas", all(abs(before[k] - after[k]) < 1e-6 for k in ("xmin", "ymin", "xmax", "ymax")))

            # ---- Tour tab (the native actions themselves are exercised by the real QGIS UI)
            page.click('.sc-tab[data-tab="tour"]')
            page.wait_for_selector(".sc-tour-actions", state="visible", timeout=30000)
            labels = page.evaluate("() => [...document.querySelectorAll('.sc-tour-actions button')].map(b => b.textContent)")
            check("Tour offers the real QGIS attribute/expression/edit/layout actions", {"Attribute table", "Select by expression", "Toggle editing", "Layout manager"} <= set(labels), json.dumps(labels))
            check("Tour lists the reasons this is QGIS, not a web map", page.locator(".sc-bullets li").count() >= 4)

            # ---- QGIS Hub: bundled community projects, opened with the page's download + project_open tools
            page.click('.sc-tab[data-tab="hub"]')
            page.wait_for_selector(".sc-hub-card", state="visible", timeout=60000)
            hub_pane = page.locator('.sc-pane[data-pane="hub"]')
            hub_text = hub_pane.inner_text()
            check("QGIS Hub tab lists the four bundled community projects", page.locator(".sc-hub-card").count() == 4 and "Charts and Diagrams Example" in hub_text, f"{page.locator('.sc-hub-card').count()} cards")
            check("QGIS Hub cards carry the creator, licence and source page", "CC BY-SA 3.0" in hub_text and "Klas Karlsson" in hub_text and hub_pane.locator('a[href="https://hub.qgis.org/geopackages/16/"]').count() == 1)
            page.locator('.sc-hub-card[data-hub-id="charts"] .sc-hub-open').click()
            page.wait_for_function("() => window.qgisShowcase?.lastHub === 'charts'", timeout=180000)
            page.wait_for_timeout(500)
            chart_info = call(page, "project_info")
            chart_layers = [l["name"] for l in call(page, "layers_list")]
            check("a QGIS Hub project opens from its bundled .qgz + GeoPackage", chart_info.get("title") == "Charts and Diagrams Example" and "polygons" in chart_layers and "single_points" in chart_layers, json.dumps(chart_layers))
            check("the QGIS Hub hand-off closes the workspace so QGIS is visible", page.evaluate("() => window.qgisWorkspace.isOpen") is False)

            # the direct link is a shareable, static ?hub=<id> URL (no cloud mount needed)
            page.goto(f"http://127.0.0.1:{args.port}/?hub=wildfires", wait_until="domcontentloaded")
            page.wait_for_function("() => window.qgisShowcase?.lastHub === 'wildfires'", timeout=240000)
            page.wait_for_timeout(500)
            fire_info = call(page, "project_info")
            fire_layers = [l["name"] for l in call(page, "layers_list")]
            check("?hub=wildfires opens the community time-series project directly", fire_info.get("title", "").endswith("California Wildfires") and len(fire_layers) == 6, json.dumps(fire_layers))
            browser.close()
    finally:
        server.terminate()
        if errors:
            print("page errors:", errors[:3])
    failed = [n for n, ok in results if not ok]
    print("OK" if not failed and not errors else f"FAILED: {failed}" + (f" + {len(errors)} page errors" if errors else ""))
    sys.exit(1 if failed or errors else 0)

if __name__ == "__main__":
    main()
