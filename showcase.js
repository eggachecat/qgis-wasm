/**
 * showcase.js — the page's Showcase view: Processing, data, print, Python, QGIS Hub and the "real QGIS" tour in one workspace view.
 *
 * Everything here is page layer: it reaches QGIS only through window.qgis (the same tool contract the agent and MCP
 * use) and through existing QGIS menu actions (`ui_trigger_action`). QGIS itself is not changed. QGIS' native
 * Processing algorithms are already exposed by `processing_list / processing_describe / processing_run`; QGIS' embedded
 * Python is disabled in this build, so the Python tab runs the page's Pyodide + PyQGIS compatibility layer.
 *
 *   document.addEventListener('ws-ready') → window.qgisWorkspace.registerView('showcase')
 *   window.qgisShowcase.show(tab) / .openHub(id) / .tab() for scripts and tests
 */
(function () {
  'use strict';

  const h = (tag, attrs = {}, ...children) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v);
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return el;
  };

  const I = {
    grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>',
  };

  const state = {
    viewEl: null, tabsEl: null, bodyEl: null, built: new Set(), panes: new Map(), active: 'processing',
    alg: null, algLoading: null, desc: new Map(), recipes: new Set(),
  };
  const hub = {
    manifest: null, loading: null, projects: [], status: null, busy: false, lastOpened: null,
  };

  const call = (tool, params = {}) => {
    if (!window.qgis) return Promise.reject(new Error('QGIS is still starting'));
    return window.qgis.call(tool, params);
  };
  const asset = (path) => new URL(path, location.href).href;
  const safeName = (name) => String(name || 'layer').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'layer';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ws = () => window.qgisWorkspace;
  const notify = (title, text, level = 'info') => { if (ws()?.notify) ws().notify(title, text, level, 7); else console.log(`${title}: ${text}`); };
  const errText = (e) => (e && (e.message || e.error || String(e))) || 'unknown error';

  async function whenReady() {
    const t0 = Date.now();
    while (!(window.qgis && window.qgisBridgeReady)) {
      if (Date.now() - t0 > 180000) throw new Error('QGIS is still loading — try again in a moment.');
      await sleep(200);
    }
  }
  async function progress(label, fn) {
    const P = window.qgisProgress;
    return P?.run ? P.run(label, fn) : fn({ set() {}, update() {} });
  }
  async function layersList() { return call('layers_list', {}); }
  async function removePrefix(prefix) {
    const list = await layersList();
    for (const l of list) if (l.name.startsWith(prefix)) await call('layers_remove', { layer: l.id });
  }
  async function removeIds(ids) {
    for (const id of ids) if (id) await call('layers_remove', { layer: id }).catch(() => {});
  }
  const runProc = (algorithm, parameters) => call('processing_run', { algorithm, parameters });
  async function addRasterResults(d, r) {
    const types = new Map((d.outputs || []).map((o) => [o.name, o.type]));
    const added = [];
    for (const [key, value] of Object.entries(r.results || {})) {
      if (types.get(key) !== 'outputRaster' || typeof value !== 'string' || !value) continue;
      try {
        const list = await layersList();
        if (list.some((l) => l.source === value)) continue;
        const ls = await call('layers_add', { uri: value, name: `${d.name} · ${key}` });
        if (Array.isArray(ls)) added.push(...ls);
      } catch (e) { /* the raster file may be unusable; the result path is still shown below */ }
    }
    return added;
  }
  const styleLayer = (layer, renderer, extra = {}) => call('layer_style_set', { layer, renderer, ...extra });
  const renameLayer = (layer, name) => call('layer_set_properties', { layer, name });
  const zoomLayer = (layer) => call('layers_zoom_to', { layer });
  async function readJson(file) { return JSON.parse((await call('files_read_text', { path: file, max_bytes: 200000 })).text); }
  function bytesFromBase64(b64) {
    const bin = atob(b64); const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function downloadBlob(bytes, filename, mime = 'application/octet-stream') {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const a = h('a', { href: url, download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async function triggerNative(action) {
    try {
      await whenReady();
      if (ws()?.close) ws().close();
      await call('ui_trigger_action', { id: action });
    } catch (e) {
      try { await call('ui_message', { title: 'Showcase', text: errText(e), level: 'critical', duration: 8 }); } catch (e2) { /* ignore */ }
    }
  }
  async function setExtentAndWait(ext) {
    let resolve; let done = false;
    const wait = new Promise((res) => { resolve = res; });
    const off = window.qgis.on('canvas.refreshed', () => { if (!done) { done = true; off(); resolve(); } });
    const timer = setTimeout(() => { if (!done) { done = true; try { off(); } catch (e) { /* ignore */ } resolve(); } }, 2500);
    try { await call('canvas_set_extent', ext); }
    catch (e) { clearTimeout(timer); try { off(); } catch (e2) { /* ignore */ } throw e; }
    await wait; clearTimeout(timer); await sleep(40);
  }

  // ================================================================ Processing

  const ENUM = {
    END_CAP_STYLE: ['Round', 'Flat', 'Square'],
    JOIN_STYLE: ['Round', 'Miter', 'Bevel'],
    STRATEGY: ['Shortest', 'Fastest'],
    DEFAULT_DIRECTION: ['Forward', 'Backward', 'Both'],
    FIELD_TYPE: ['Float', 'Integer', 'String', 'Date', 'Time', 'DateTime', 'Boolean', 'Binary', 'String list', 'Integer list', 'Double list'],
    ACTION_ON_EXISTING_FILE: ['Overwrite', 'Skip existing', 'Abort'],
  };
  const DEST_TYPES = new Set(['sink', 'rasterDestination', 'fileDestination', 'folderDestination', 'file', 'folder']);
  const SOURCE_TYPES = new Set(['source', 'vector', 'raster', 'layer']);
  const SIMPLE_TYPES = new Set(['number', 'distance', 'integer', 'string', 'expression', 'field', 'enum', 'boolean', 'crs', 'point', ...DEST_TYPES, ...SOURCE_TYPES]);

  async function loadAlgorithms() {
    if (state.alg) return state.alg;
    if (!state.algLoading) {
      state.algLoading = (async () => {
        await whenReady();
        const list = await call('processing_list', {});
        state.alg = Array.isArray(list) ? list : [];
        return state.alg;
      })().finally(() => { state.algLoading = null; });
    }
    return state.algLoading;
  }
  async function describe(id) {
    if (state.desc.has(id)) return state.desc.get(id);
    const d = await call('processing_describe', { algorithm: id });
    state.desc.set(id, d);
    return d;
  }

  function layerSelect(layers, kind, selected) {
    const pool = layers.filter((l) => (kind === 'raster' ? l.type === 'raster' : l.type === 'vector'));
    const sel = h('select', { class: 'sc-input' });
    if (!pool.length) {
      sel.append(h('option', { value: '' }, kind === 'raster' ? '— no raster layer in the project —' : '— no vector layer in the project —'));
      return sel;
    }
    if (kind !== 'raster') sel.append(h('option', { value: '' }, '— choose a layer —'));
    for (const l of pool) sel.append(h('option', { value: l.id }, `${l.name} (${l.geometry || l.type}${l.featureCount != null ? `, ${l.featureCount}` : ''})`));
    const match = selected && pool.find((l) => l.id === selected);
    if (match) sel.value = match.id;
    else if (selected && pool.find((l) => l.name === selected)) sel.value = pool.find((l) => l.name === selected).id;
    return sel;
  }

  /**
   * Build a generic form from processing_describe. Returns { el, read } where read() yields the parameter object.
   * Types the quick form can represent get a real control; exotic types get a text field and a warning.
   */
  function parameterForm(desc, layers) {
    const specs = [];
    const fieldDatalist = h('datalist', { id: 'sc-field-names' });
    const seenFields = new Set();
    for (const l of layers) for (const f of l.fields || []) if (!seenFields.has(f)) { seenFields.add(f); fieldDatalist.append(h('option', { value: f })); }
    const warning = [];
    const grid = h('div', { class: 'sc-form' });
    for (const p of desc.parameters || []) {
      if (!SIMPLE_TYPES.has(p.type)) warning.push(`${p.name} (${p.type})`);
      const label = h('label', { class: 'sc-label' }, `${p.description || p.name}${p.optional ? '' : ' *'}`);
      const name = p.name;
      const def = p.default;
      let control, get;
      if (p.type === 'source' || p.type === 'vector' || p.type === 'layer' || p.type === 'raster') {
        control = layerSelect(layers, p.type === 'raster' ? 'raster' : 'vector', typeof def === 'string' ? def : null);
        if (p.type !== 'raster' && !p.optional && layers.some((l) => l.type === 'vector')) {
          const first = layers.find((l) => l.type === 'vector');
          if (!control.value && first) control.value = first.id;
        }
        if (p.type === 'raster' && layers.some((l) => l.type === 'raster')) {
          const first = layers.find((l) => l.type === 'raster');
          if (!control.value && first) control.value = first.id;
        }
        get = () => control.value;
      } else if (p.type === 'enum') {
        const opts = ENUM[name];
        if (opts) {
          control = h('select', { class: 'sc-input' });
          if (p.optional) control.append(h('option', { value: '' }, '— default —'));
          opts.forEach((o, i) => control.append(h('option', { value: String(i) }, `${o} (${i})`)));
          if (def !== null && def !== undefined) control.value = String(def);
          else if (!p.optional) control.value = '0';
          get = () => control.value;
        } else {
          control = h('input', { class: 'sc-input', type: 'text', value: def === null || def === undefined ? '' : String(def), placeholder: 'numeric option index' });
          get = () => control.value;
        }
      } else if (p.type === 'boolean') {
        control = h('input', { type: 'checkbox' });
        control.checked = def === true;
        get = () => control.checked;
      } else if (p.type === 'number' || p.type === 'distance' || p.type === 'integer') {
        control = h('input', { class: 'sc-input', type: 'number', step: 'any', value: def === null || def === undefined ? '' : String(def) });
        get = () => control.value;
      } else if (p.type === 'point') {
        const x = h('input', { class: 'sc-input', type: 'number', step: 'any', placeholder: 'x' });
        const y = h('input', { class: 'sc-input', type: 'number', step: 'any', placeholder: 'y' });
        if (typeof def === 'string' && def.includes(',')) { const [a, b] = def.split(','); x.value = a.trim(); y.value = b.trim(); }
        control = h('div', { class: 'sc-inline' }, x, y);
        get = () => (x.value === '' && y.value === '' ? '' : `${x.value},${y.value}`);
      } else if (p.type === 'field') {
        control = h('input', { class: 'sc-input', type: 'text', list: 'sc-field-names', value: def === null || def === undefined ? '' : String(def), placeholder: 'field name' });
        get = () => control.value;
      } else if (DEST_TYPES.has(p.type)) {
        control = h('input', { class: 'sc-input', type: 'text', value: def === null || def === undefined ? '' : String(def), placeholder: 'temporary output' });
        get = () => control.value;
      } else {
        control = h('input', { class: 'sc-input', type: 'text', value: def === null || def === undefined ? '' : String(def), placeholder: p.type });
        get = () => control.value;
      }
      control.setAttribute?.('data-param', name);
      grid.append(h('div', { class: 'sc-field' }, label, control));
      specs.push({ p, name, get, control, dest: DEST_TYPES.has(p.type) });
    }
    grid.append(fieldDatalist);
    if (warning.length) grid.append(h('p', { class: 'sc-note sc-warn' }, `Some advanced parameter types are entered as text: ${warning.slice(0, 6).join(', ')}${warning.length > 6 ? '…' : ''}.`));
    const read = () => {
      const params = {};
      for (const s of specs) {
        const { p, name } = s;
        let v = s.get();
        if (typeof v === 'string') v = v.trim();
        if (s.dest) { if (v) params[name] = v; continue; }
        if (p.type === 'boolean') { params[name] = v; continue; }
        if (v === '' || v === undefined || v === null) { if (!p.optional) throw new Error(`Choose/enter a value for ${p.description || name}`); continue; }
        if (p.type === 'number' || p.type === 'distance' || p.type === 'integer') {
          const n = Number(v);
          if (!Number.isFinite(n)) throw new Error(`${p.description || name} must be a number`);
          params[name] = p.type === 'integer' ? Math.trunc(n) : n;
        } else params[name] = v;
      }
      return params;
    };
    return { el: grid, read };
  }

  async function openAlgorithm(host, listWrap, a, back) {
    const form = h('div', { class: 'sc-stack' });
    host.replaceChildren(form); host.hidden = false; listWrap.hidden = true;
    const backBtn = h('button', { class: 'sc-btn sc-back', type: 'button', html: `${I.arrow}<span>All algorithms</span>`, onclick: back });
    form.append(h('div', { class: 'sc-crumbs' }, backBtn));
    const loading = h('p', { class: 'sc-note' }, `Loading ${a.name}…`);
    form.append(loading);
    try {
      const [d, layers] = await Promise.all([describe(a.id), layersList()]);
      const title = h('div', { class: 'sc-card-title' }, d.name, h('small', {}, d.id));
      const help = d.help ? h('details', { class: 'sc-help' }, h('summary', {}, 'Algorithm help'), h('p', {}, String(d.help).replace(/<[^>]+>/g, ' ').slice(0, 4000))) : null;
      const pf = parameterForm(d, layers);
      const status = h('div', { class: 'sc-status', role: 'status' });
      const run = h('button', { class: 'sc-btn primary sc-run-alg', type: 'button' }, 'Run algorithm');
      const results = h('div', { class: 'sc-alg-result' });
      run.addEventListener('click', async () => {
        if (run.disabled) return;
        let params;
        try { params = pf.read(); } catch (e) { status.textContent = e.message; status.className = 'sc-status sc-error'; return; }
        run.disabled = true; status.textContent = 'Running…'; status.className = 'sc-status'; results.replaceChildren();
        try {
          const r = await progress(`Processing: ${d.name}`, async (task) => { task.set(d.name); return runProc(a.id, params); });
          const added = (Array.isArray(r.layers) ? [...r.layers] : []).concat(await addRasterResults(d, r));
          status.textContent = added.length ? `Done — ${added.length} layer${added.length === 1 ? '' : 's'} added.` : 'Done — the algorithm returned no layer.';
          status.className = 'sc-status sc-ok';
          if (added.length) {
            const box = h('div', { class: 'sc-result-layers' }, ...added.map((l) => h('div', { class: 'sc-result-layer' },
              h('span', {}, l.name || l.id),
              h('button', { class: 'sc-btn small', type: 'button', onclick: () => zoomLayer(l.id).catch((e) => notify('Showcase', errText(e), 'critical')) }, 'Zoom'),
            )));
            results.append(box);
          }
          if (r.results && Object.keys(r.results).length) results.append(h('details', { class: 'sc-help' }, h('summary', {}, 'Results'), h('pre', {}, JSON.stringify(r.results, null, 2).slice(0, 4000))));
          if (r.log) results.append(h('details', { class: 'sc-help' }, h('summary', {}, 'Processing log'), h('pre', {}, String(r.log).slice(0, 4000))));
        } catch (e) {
          status.textContent = errText(e); status.className = 'sc-status sc-error';
        } finally { run.disabled = false; }
      });
      const bar = h('div', { class: 'sc-actions' }, run, status);
      form.replaceChildren(
        h('div', { class: 'sc-crumbs' }, backBtn),
        title,
        help,
        pf.el,
        bar,
        results,
      );
    } catch (e) {
      form.replaceChildren(backBtn, h('p', { class: 'sc-status sc-error' }, errText(e)));
    }
  }

  const RECIPES = [
    {
      id: 'terrain',
      title: 'Terrain: Mont Blanc',
      blurb: 'A 600 × 600 DEM → hillshade and slope. The two results are added to the project (the DEM itself is hidden).',
      credit: 'SRTM (NASA/USGS), public domain',
      run: async (task) => {
        await removePrefix('Showcase · Terrain');
        task.set('Downloading the sample DEM');
        await call('download', { url: asset('demo/showcase/mont_blanc_dem.asc'), path: '/home/web_user/showcase/mont_blanc_dem.asc' });
        await call('files_write_text', { path: '/home/web_user/showcase/mont_blanc_dem.prj', text: 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]' });
        const [dem] = await call('layers_add', { uri: '/home/web_user/showcase/mont_blanc_dem.asc', name: 'Showcase · Terrain / DEM' });
        if (!dem) throw new Error('could not load the DEM');
        task.set('Hillshade');
        const hsPath = '/home/web_user/showcase/terrain-hillshade.tif';
        await runProc('native:hillshade', { INPUT: dem.id, OUTPUT: hsPath });
        const hsl = (await call('layers_add', { uri: hsPath, name: 'Showcase · Terrain / Hillshade' }))[0];
        task.set('Slope');
        const slPath = '/home/web_user/showcase/terrain-slope.tif';
        await runProc('native:slope', { INPUT: dem.id, OUTPUT: slPath });
        const sll = (await call('layers_add', { uri: slPath, name: 'Showcase · Terrain / Slope' }))[0];
        await call('layer_set_properties', { layer: dem.id, visible: false });
        if (sll) await call('layer_set_properties', { layer: sll.id, visible: false });
        if (hsl) await call('layer_set_properties', { layer: hsl.id, visible: true });
        await zoomLayer(hsl ? hsl.id : dem.id);
        return { headline: `Hillshade${sll ? ' + slope' : ''} added${sll ? ' (slope hidden)' : ''}.`, layers: [hsl, sll, dem].filter(Boolean).map((l) => l.name || l.id) };
      },
    },
    {
      id: 'whitespace',
      title: 'Site selection: market white space',
      blurb: '603 cities with >100,000 people → 75 km catchments → the land more than 75 km from any of them. A buffer/dissolve/overlay analysis for spotting underserved areas.',
      credit: 'Natural Earth cities; QGIS world map countries',
      run: async (task) => {
        await removePrefix('Showcase · Catchments');
        task.set('Loading cities');
        const cities = (await call('layers_add', { uri: asset('demo/showcase/europe_cities.geojson'), name: 'Showcase · Catchments / Europe cities (>100k)' }))[0];
        if (!cities) throw new Error('could not load the city sample');
        task.set('Finding a countries layer');
        let all = await layersList();
        let countries = all.find((l) => l.type === 'vector' && (l.fields || []).includes('ISO_A3') && !l.name.startsWith('Showcase ·'));
        if (!countries) {
          const added = await call('layers_add', { uri: '/qgis/share/qgis/resources/data/world_map.gpkg', layer: 'countries', name: 'Showcase · Catchments / Countries (base)' });
          countries = added[0];
        }
        if (!countries) throw new Error('a countries layer is required');
        const iso = ['ALB','AND','AUT','BEL','BIH','BGR','HRV','CYP','CZE','DNK','EST','FIN','FRA','DEU','GRC','HUN','ISL','IRL','ITA','LVA','LIE','LTU','LUX','MLT','MDA','MCO','MNE','NLD','MKD','NOR','POL','PRT','ROU','SMR','SRB','SVK','SVN','ESP','SWE','CHE','UKR','GBR','VAT','BLR'];
        task.set('Reprojecting and buffering cities');
        const c3035 = (await runProc('native:reprojectlayer', { INPUT: cities.id, TARGET_CRS: 'EPSG:3035' })).layers[0];
        const buffered = (await runProc('native:buffer', { INPUT: c3035.id, DISTANCE: 75000, SEGMENTS: 12, END_CAP_STYLE: '0', JOIN_STYLE: '0', MITER_LIMIT: 2, DISSOLVE: false, SEPARATE_DISJOINT: false })).layers[0];
        const coverage = (await runProc('native:dissolve', { INPUT: buffered.id, SEPARATE_DISJOINT: false })).layers[0];
        task.set('Extracting Europe and computing the gaps');
        const expr = `"ISO_A3" IN (${iso.map((x) => `'${x}'`).join(',')})`;
        const eu = (await runProc('native:extractbyexpression', { INPUT: countries.id, EXPRESSION: expr })).layers;
        const euMain = eu.find((l) => /matching/i.test(l.name) || l.featureCount > 0) || eu[0];
        const eu3035 = (await runProc('native:reprojectlayer', { INPUT: euMain.id, TARGET_CRS: 'EPSG:3035' })).layers[0];
        const gap = (await runProc('native:difference', { INPUT: eu3035.id, OVERLAY: coverage.id })).layers[0];
        if (!gap) throw new Error('the white-space analysis returned no layer');
        task.set('Styling the result');
        await renameLayer(coverage.id, 'Showcase · Catchments / 75 km coverage');
        await renameLayer(gap.id, 'Showcase · Catchments / Market white space (>75 km)');
        await styleLayer(cities.id, { type: 'single', symbol: { color: '#1d4ed8', stroke_color: '#ffffff', stroke_width: 0.25, size: 2.1, shape: 'circle' } });
        await styleLayer(coverage.id, { type: 'single', symbol: { color: '#3b82f6', opacity: 0.16, stroke_color: '#2563eb', stroke_width: 0.1 } });
        await styleLayer(gap.id, { type: 'single', symbol: { color: '#f97316', opacity: 0.55, stroke_color: '#c2410c', stroke_width: 0.12 } });
        await call('layer_set_properties', { layer: cities.id, visible: true });
        await call('layer_set_properties', { layer: coverage.id, visible: true });
        await call('layer_set_properties', { layer: gap.id, visible: true });
        await removeIds([c3035.id, buffered.id, ...eu.filter((l) => l !== euMain).map((l) => l.id), euMain.id, eu3035.id]);
        await zoomLayer(gap.id);
        return { headline: `${gap.featureCount ?? ''} uncovered area${gap.featureCount === 1 ? '' : 's'} added; ${cities.featureCount} cities, 75 km catchments.`, layers: [gap.name, coverage.name, cities.name] };
      },
    },
    {
      id: 'servicearea',
      title: '15-minute service area (live OpenStreetMap)',
      blurb: 'Fetches OSM roads around Innsbruck, builds the network and computes a service area from a start point. Needs network access; the OSM source is part of the default preset.',
      credit: '© OpenStreetMap contributors, ODbL 1.0',
      run: async (task) => {
        await removePrefix('Showcase · Accessibility');
        task.set('Fetching OpenStreetMap roads (Overpass)');
        const src = await call('sources_load', { source: 'osm', collection: 'roads', bbox: '11.36,47.24,11.46,47.30', limit: 2000, name: 'Showcase · Accessibility / OSM roads', zoom: false });
        const roads = (src.layers || [])[0];
        if (!roads) throw new Error('the OSM source returned no roads');
        task.set('Running the network analysis');
        await call('files_write_text', { path: '/home/web_user/showcase/start.geojson', text: '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"Innsbruck centre"},"geometry":{"type":"Point","coordinates":[11.4,47.27]}}]}' });
        const start = (await call('layers_add', { uri: '/home/web_user/showcase/start.geojson', name: 'Showcase · Accessibility / Start' }))[0];
        const sa = await runProc('native:serviceareafrompoint', { INPUT: roads.id, STRATEGY: '0', DEFAULT_DIRECTION: '2', TOLERANCE: 0.0002, START_POINT: '11.4,47.27', TRAVEL_COST2: 0.02, INCLUDE_BOUNDS: false });
        const out = sa.layers || [];
        const lines = out.find((l) => /lines/i.test(l.name) || l.geometry === 'Line');
        const boundary = out.find((l) => l !== lines);
        if (!lines && !boundary) throw new Error('the service area returned no layer');
        await styleLayer(roads.id, { type: 'single', symbol: { color: '#64748b', stroke_color: '#64748b', width: 0.14 } });
        if (lines) await styleLayer(lines.id, { type: 'single', symbol: { color: '#dc2626', stroke_color: '#dc2626', width: 0.45 } });
        if (boundary) await styleLayer(boundary.id, { type: 'single', symbol: { color: '#ef4444', opacity: 0.22, stroke_color: '#b91c1c', stroke_width: 0.3 } });
        if (start) await styleLayer(start.id, { type: 'single', symbol: { color: '#111827', stroke_color: '#ffffff', stroke_width: 0.4, size: 3.2, shape: 'circle' } });
        if (lines) await renameLayer(lines.id, 'Showcase · Accessibility / Service area lines');
        if (boundary) await renameLayer(boundary.id, 'Showcase · Accessibility / Service area boundary');
        await zoomLayer(boundary ? boundary.id : lines ? lines.id : roads.id);
        return { headline: `Network service area created (${roads.featureCount} OSM road features).`, layers: [roads.name, lines?.name, boundary?.name, start?.name].filter(Boolean) };
      },
    },
  ];

  function buildProcessing(pane) {
    const intro = h('p', { class: 'sc-note' }, 'QGIS\u2019 own C++ Processing algorithms, driven by the same bridge tools the agent uses. The case cards fetch or bundle a small dataset and add styled results; the toolbox below exposes the rest.');
    const recipeGrid = h('div', { class: 'sc-recipes' });
    for (const r of RECIPES) {
      const status = h('div', { class: 'sc-status', role: 'status' });
      const btn = h('button', { class: 'sc-btn primary', type: 'button' }, 'Run');
      const card = h('div', { class: 'sc-recipe', 'data-recipe': r.id },
        h('div', { class: 'sc-card-title' }, r.title),
        h('p', { class: 'sc-note' }, r.blurb),
        h('div', { class: 'sc-credit' }, r.credit),
        h('div', { class: 'sc-actions' }, btn),
        status,
      );
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        btn.disabled = true; status.className = 'sc-status'; status.textContent = 'Running…';
        try {
          const res = await progress(`Showcase: ${r.title}`, async (task) => r.run(task));
          status.textContent = res?.headline || 'Done.'; status.className = 'sc-status sc-ok';
          notify('Showcase', res?.headline || r.title, 'success');
        } catch (e) { status.textContent = errText(e); status.className = 'sc-status sc-error'; }
        finally { btn.disabled = false; }
      });
      recipeGrid.append(card);
    }
    recipeGrid.dataset.ready = 'true';

    const search = h('input', { class: 'sc-input sc-alg-search', type: 'search', placeholder: 'Search Processing algorithms…', 'aria-label': 'Search Processing algorithms' });
    const count = h('div', { class: 'sc-muted-note sc-alg-count' });
    const list = h('div', { class: 'sc-alg-list', role: 'list' });
    const listWrap = h('div', { class: 'sc-stack' }, search, count, list);
    const formHost = h('div', { class: 'sc-stack', hidden: true });
    const toolbox = h('div', { class: 'sc-card' },
      h('div', { class: 'sc-section-title' }, 'Processing toolbox'),
      h('p', { class: 'sc-note' }, 'Native C++ algorithms only — this build has no embedded Python, so the desktop Processing provider algorithms are not available. Use the agent or the QGIS UI for complex parameter types.'),
      listWrap, formHost,
    );
    pane.append(intro, recipeGrid, toolbox);

    async function renderAlgorithms() {
      try {
        const algorithms = await loadAlgorithms();
        count.textContent = `${algorithms.length} algorithms available.`;
        search.placeholder = `Search ${algorithms.length} algorithms…`;
        const draw = () => {
          const term = search.value.trim().toLowerCase();
          const items = term ? algorithms.filter((a) => `${a.name} ${a.id} ${a.group}`.toLowerCase().includes(term)) : algorithms;
          const shown = items.slice(0, 180);
          count.textContent = `${items.length} of ${algorithms.length} algorithms${items.length > shown.length ? ' — narrow the search to see more' : ''}.`;
          list.replaceChildren(...shown.map((a) => h('button', { class: 'sc-alg', type: 'button', 'data-alg': a.id, role: 'listitem', onclick: () => openAlgorithm(formHost, listWrap, a, back) },
            h('b', {}, a.name), h('small', {}, `${a.id} · ${a.group}`))));
        };
        back = () => { formHost.hidden = true; formHost.replaceChildren(); listWrap.hidden = false; };
        const backFn = back;
        search.addEventListener('input', draw);
        draw();
      } catch (e) {
        count.textContent = `Could not list algorithms: ${errText(e)}`;
      }
    }
    let back = null;
    renderAlgorithms();
  }

  // ================================================================ tabs (implemented below)
  function buildData(pane) {
    const intro = h('p', { class: 'sc-note' }, 'Inspect and query the project\u2019s vector layers, add a calculated field with Processing, save a GeoPackage, and hand off to the real QGIS attribute table / expression dialog for editing. QGIS stays the source of truth; this view only calls the same bridge tools.');
    const layerSel = h('select', { class: 'sc-input sc-data-layer' });
    const refreshBtn = h('button', { class: 'sc-btn small', type: 'button' }, 'Refresh list');
    const meta = h('div', { class: 'sc-note sc-data-meta' });
    const tableHost = h('div', { class: 'sc-table-scroll sc-data-table' });
    const expr = h('input', { class: 'sc-input sc-data-expr', type: 'text', placeholder: 'expression: e.g. "ISO_A3" = \'DEU\'' });
    const applyBtn = h('button', { class: 'sc-btn small', type: 'button' }, 'Filter table');
    const clearBtn = h('button', { class: 'sc-btn small', type: 'button' }, 'Clear');
    const selectBtn = h('button', { class: 'sc-btn small', type: 'button' }, 'Select on map');
    const evalBtn = h('button', { class: 'sc-btn small', type: 'button' }, 'Evaluate');
    const exprStatus = h('div', { class: 'sc-status', role: 'status' });
    const exprOut = h('pre', { class: 'sc-output', hidden: true });
    const fieldName = h('input', { class: 'sc-input sc-field-name', type: 'text', placeholder: 'new field name' });
    const fieldType = h('select', { class: 'sc-input sc-field-type' }, ...[['0', 'Float'], ['1', 'Integer'], ['2', 'String'], ['3', 'Date'], ['4', 'Time'], ['5', 'DateTime'], ['6', 'Boolean']].map(([v, l]) => h('option', { value: v }, l)));
    const fieldFormula = h('input', { class: 'sc-input sc-field-formula', type: 'text', placeholder: 'QGIS expression, e.g. "pop_max" / 1000' });
    const calcBtn = h('button', { class: 'sc-btn small', type: 'button' }, 'Add calculated field');
    const calcStatus = h('div', { class: 'sc-status', role: 'status' });
    const exportPath = h('input', { class: 'sc-input', type: 'text' });
    const saveBtn = h('button', { class: 'sc-btn small', type: 'button' }, 'Save as GeoPackage');
    const downloadBtn = h('button', { class: 'sc-btn small', type: 'button', disabled: true }, 'Download .gpkg');
    const exportStatus = h('div', { class: 'sc-status', role: 'status' });
    let lastExport = null;
    let current = [];

    async function refreshLayers(selectId) {
      try {
        await whenReady();
        current = (await layersList()).filter((l) => l.type === 'vector');
        const want = selectId || layerSel.value;
        layerSel.replaceChildren(...(current.length ? current.map((l) => h('option', { value: l.id }, `${l.name} (${l.featureCount ?? '?'} features)`)) : [h('option', { value: '' }, '— no vector layer in the project —')]));
        if (want && current.some((l) => l.id === want)) layerSel.value = want;
        await showLayer();
      } catch (e) { meta.textContent = errText(e); meta.className = 'sc-status sc-error'; }
    }
    async function showLayer() {
      const id = layerSel.value;
      const layer = current.find((l) => l.id === id);
      if (!layer) { meta.textContent = current.length ? 'Choose a layer.' : 'No vector layer in the project. Load the demo project or run a case first.'; tableHost.replaceChildren(); return; }
      const exprValue = expr.value.trim();
      meta.className = 'sc-note sc-data-meta';
      meta.textContent = `${layer.name} · ${layer.featureCount ?? '?'} features · ${(layer.fields || []).length} fields${exprValue ? ' · filtered' : ''}`;
      let result;
      try { result = await call('layer_features', { layer: id, expression: exprValue || undefined, limit: 40 }); }
      catch (e) { meta.textContent = errText(e); meta.className = 'sc-status sc-error'; tableHost.replaceChildren(); return; }
      const fields = layer.fields || [];
      const features = result.features || [];
      const table = h('table', { class: 'sc-table' });
      const thead = h('thead', {}, h('tr', {}, ...fields.map((f) => h('th', {}, f))));
      const tbody = h('tbody', {}, ...features.map((f) => h('tr', {}, ...fields.map((fname) => {
        const v = f.properties?.[fname];
        const text = v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);
        return h('td', { title: text.length > 120 ? text : undefined }, text.length > 120 ? `${text.slice(0, 118)}\u2026` : text);
      }))));
      table.append(thead, tbody);
      tableHost.replaceChildren(table);
      if (!features.length) tableHost.prepend(h('p', { class: 'sc-note' }, 'No features match.'));
      exportPath.value = `/home/web_user/exports/${safeName(layer.name)}.gpkg`;
      exportPath.dataset.layer = id;
      downloadBtn.disabled = true; lastExport = null;
    }
    layerSel.addEventListener('change', () => { expr.value = ''; exprStatus.textContent = ''; exprOut.hidden = true; showLayer(); });
    refreshBtn.addEventListener('click', () => refreshLayers(layerSel.value));
    applyBtn.addEventListener('click', showLayer);
    clearBtn.addEventListener('click', () => { expr.value = ''; exprStatus.textContent = ''; exprOut.hidden = true; showLayer(); });
    selectBtn.addEventListener('click', async () => {
      const layer = current.find((l) => l.id === layerSel.value); if (!layer) return;
      if (!expr.value.trim()) { exprStatus.textContent = 'Enter an expression first.'; exprStatus.className = 'sc-status sc-error'; return; }
      try {
        const r = await call('layer_select', { layer: layer.id, expression: expr.value.trim() });
        exprStatus.textContent = `Selected ${r?.selected ?? r?.count ?? '?'} feature(s) on the map.`; exprStatus.className = 'sc-status sc-ok';
      } catch (e) { exprStatus.textContent = errText(e); exprStatus.className = 'sc-status sc-error'; }
    });
    evalBtn.addEventListener('click', async () => {
      const layer = current.find((l) => l.id === layerSel.value); if (!layer) return;
      if (!expr.value.trim()) { exprStatus.textContent = 'Enter an expression first.'; exprStatus.className = 'sc-status sc-error'; return; }
      try {
        const v = await call('expression_evaluate', { layer: layer.id, expression: expr.value.trim() });
        exprOut.textContent = typeof v === 'string' ? v : JSON.stringify(v, null, 2); exprOut.hidden = false;
        exprStatus.textContent = 'Evaluation result:'; exprStatus.className = 'sc-status';
      } catch (e) { exprOut.textContent = errText(e); exprOut.hidden = false; exprStatus.textContent = 'Expression failed.'; exprStatus.className = 'sc-status sc-error'; }
    });
    calcBtn.addEventListener('click', async () => {
      const layer = current.find((l) => l.id === layerSel.value);
      if (!layer) { calcStatus.textContent = 'Choose a layer.'; calcStatus.className = 'sc-status sc-error'; return; }
      if (!fieldName.value.trim() || !fieldFormula.value.trim()) { calcStatus.textContent = 'Enter a field name and an expression.'; calcStatus.className = 'sc-status sc-error'; return; }
      calcBtn.disabled = true; calcStatus.className = 'sc-status'; calcStatus.textContent = 'Calculating…';
      try {
        const r = await call('processing_run', { algorithm: 'native:fieldcalculator', parameters: { INPUT: layer.id, FIELD_NAME: fieldName.value.trim(), FIELD_TYPE: fieldType.value, FIELD_LENGTH: 0, FIELD_PRECISION: 0, FORMULA: fieldFormula.value.trim() } });
        const added = (r.layers || [])[0];
        calcStatus.textContent = added ? `Added ${added.name}.` : 'No result layer.'; calcStatus.className = 'sc-status sc-ok';
        if (added) { await refreshLayers(added.id); fieldName.value = ''; }
      } catch (e) { calcStatus.textContent = errText(e); calcStatus.className = 'sc-status sc-error'; }
      finally { calcBtn.disabled = false; }
    });
    saveBtn.addEventListener('click', async () => {
      const layer = current.find((l) => l.id === layerSel.value);
      if (!layer) { exportStatus.textContent = 'Choose a layer.'; exportStatus.className = 'sc-status sc-error'; return; }
      const path = exportPath.value.trim();
      if (!path.toLowerCase().endsWith('.gpkg') || !path.startsWith('/')) { exportStatus.textContent = 'Use an absolute path ending in .gpkg.'; exportStatus.className = 'sc-status sc-error'; return; }
      saveBtn.disabled = true; exportStatus.className = 'sc-status'; exportStatus.textContent = 'Saving GeoPackage…'; downloadBtn.disabled = true;
      try {
        const dir = path.slice(0, path.lastIndexOf('/'));
        if (dir) await call('files_write_text', { path: `${dir}/.keep`, text: '' }).catch(() => {});
        await call('processing_run', { algorithm: 'native:savefeatures', parameters: { INPUT: layer.id, OUTPUT: path, LAYER_NAME: layer.name, ACTION_ON_EXISTING_FILE: '0' } });
        lastExport = { path, name: path.split('/').pop() };
        exportStatus.textContent = `Saved ${path}.`; exportStatus.className = 'sc-status sc-ok';
        downloadBtn.disabled = false;
      } catch (e) { exportStatus.textContent = errText(e); exportStatus.className = 'sc-status sc-error'; }
      finally { saveBtn.disabled = false; }
    });
    downloadBtn.addEventListener('click', async () => {
      if (!lastExport) return;
      try {
        const r = await call('file_base64', { path: lastExport.path });
        downloadBlob(bytesFromBase64(r.base64), lastExport.name, r.mimeType || 'application/octet-stream');
        exportStatus.textContent = `Downloaded ${lastExport.name} (${Math.round((r.size || 0) / 1024)} KB).`;
      } catch (e) { exportStatus.textContent = errText(e); exportStatus.className = 'sc-status sc-error'; }
    });
    const qgisBtn = (label, action) => h('button', { class: 'sc-btn small', type: 'button', onclick: () => triggerNative(action) }, label);
    pane.append(
      intro,
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'Browse a layer'),
        h('div', { class: 'sc-inline' }, layerSel, refreshBtn),
        meta, tableHost),
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'QGIS expressions'),
        h('p', { class: 'sc-note' }, 'Filter the table, select matching features on the map, or evaluate a scalar expression against the layer.'),
        expr, h('div', { class: 'sc-actions' }, applyBtn, clearBtn, selectBtn, evalBtn, exprStatus), exprOut),
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'Field calculator (Processing)'),
        h('p', { class: 'sc-note' }, 'Adds a new temporary layer with the calculated field; the original layer is untouched.'),
        h('div', { class: 'sc-inline' }, fieldName, fieldType), fieldFormula,
        h('div', { class: 'sc-actions' }, calcBtn, calcStatus)),
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'GeoPackage export'),
        h('p', { class: 'sc-note' }, 'Writes the selected layer to a GeoPackage in the page\u2019s virtual filesystem with native:savefeatures, then downloads it from the browser.'),
        exportPath, h('div', { class: 'sc-actions' }, saveBtn, downloadBtn, exportStatus)),
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'Continue in QGIS\u2019 own data UI'),
        h('p', { class: 'sc-note' }, 'The attribute table, select-by-expression dialog and edit mode are the real QGIS desktop UI. These buttons close this panel and trigger the existing QGIS action; in the Layers panel (left) select the layer first, then use the dialog. Editing writes to the layer\u2019s GeoPackage in the page filesystem.'),
        h('div', { class: 'sc-actions' }, qgisBtn('Open attribute table', 'mActionOpenTable'), qgisBtn('Select by expression', 'mActionSelectByExpression'), qgisBtn('Toggle editing', 'mActionToggleEditing'))),
    );
    refreshLayers();
    pane._refresh = () => refreshLayers(layerSel.value);
  }

  // ================================================================ Print helpers
  const A4_PT = { portrait: { w: 595.28, h: 841.89 }, landscape: { w: 841.89, h: 595.28 } };
  const POSTER_FONT = '"Inter", "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif';

  function bboxOfGeometry(geom) {
    if (!geom) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const walk = (c) => {
      if (!Array.isArray(c)) return;
      if (typeof c[0] === 'number') {
        if (Number.isFinite(c[0]) && Number.isFinite(c[1])) { minX = Math.min(minX, c[0]); maxX = Math.max(maxX, c[0]); minY = Math.min(minY, c[1]); maxY = Math.max(maxY, c[1]); }
      } else for (const x of c) walk(x);
    };
    if (geom.type === 'GeometryCollection') {
      for (const g of geom.geometries || []) { const b = bboxOfGeometry(g); if (b) { minX = Math.min(minX, b.minX); maxX = Math.max(maxX, b.maxX); minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY); } }
    } else walk(geom.coordinates);
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  }
  function ringArea(ring) {
    if (!Array.isArray(ring) || ring.length < 3) return 0;
    let a = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
    return Math.abs(a) / 2;
  }
  // Atlas framing: for a multi-part feature, use its largest polygon (the mainland) so overseas islands don't shrink
  // the main map. Points/lines and single polygons keep their full bounding box.
  function bboxOfFeature(geom) {
    if (!geom) return null;
    if (geom.type === 'MultiPolygon') {
      let bestArea = -1, bestBBox = null;
      for (const poly of geom.coordinates || []) {
        const area = poly.length ? ringArea(poly[0]) : 0;
        const b = bboxOfGeometry({ type: 'Polygon', coordinates: poly });
        if (b && area > bestArea) { bestArea = area; bestBBox = b; }
      }
      if (bestBBox) return bestBBox;
    }
    if (geom.type === 'GeometryCollection') {
      let bestArea = -1, bestBBox = null;
      for (const g of geom.geometries || []) {
        if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') continue;
        const b = bboxOfFeature(g);
        let area = 0;
        if (g.type === 'Polygon') area = ringArea(g.coordinates?.[0] || []);
        else for (const poly of g.coordinates || []) area += ringArea(poly[0] || []);
        if (b && area > bestArea) { bestArea = area; bestBBox = b; }
      }
      return bestBBox || bboxOfGeometry(geom);
    }
    return bboxOfGeometry(geom);
  }
  function niceDistance(v) {
    if (!(v > 0)) return 0;
    const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p;
    return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p;
  }
  function groundSpanMeters(ext) {
    const xspan = Math.abs(ext.xmax - ext.xmin);
    if (/4326|CRS84|4979/i.test(ext.crs || '')) {
      const midLat = ((ext.ymin + ext.ymax) / 2) * Math.PI / 180;
      return xspan * 111320 * Math.max(0.01, Math.cos(midLat));
    }
    return xspan; // projected map units, assumed metres (EPSG:3857 and the common metric projections)
  }
  function fitFont(ctx, text, maxWidth, size, weight = '600', min = 10) {
    let s = size;
    for (;;) {
      ctx.font = `${weight} ${s}px ${POSTER_FONT}`;
      if (s <= min || ctx.measureText(text).width <= maxWidth) break;
      s -= 1;
    }
    return s;
  }
  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function jpegBytes(canvas, quality = 0.92) {
    const b64 = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    return { jpeg: bytesFromBase64(b64), width: canvas.width, height: canvas.height };
  }
  function pdfFromJpegs(pages, pageW, pageH) {
    const enc = new TextEncoder();
    const parts = []; let len = 0; const offsets = [];
    const put = (s) => { const b = enc.encode(s); parts.push(b); len += b.length; };
    const push = (b) => { parts.push(b); len += b.length; };
    put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const n = pages.length, infoNum = 3 + 3 * n, total = infoNum + 1;
    const obj = (num, body) => { offsets[num] = len; put(`${num} 0 obj\n`); body(); put('\nendobj\n'); };
    obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
    const kids = pages.map((_, i) => `${3 + 3 * i} 0 R`).join(' ');
    obj(2, () => put(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
    pages.forEach((pg, i) => {
      const pageNum = 3 + 3 * i, contentNum = pageNum + 1, imageNum = pageNum + 2;
      obj(pageNum, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 ${imageNum} 0 R >> >> /Contents ${contentNum} 0 R >>`));
      const stream = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`;
      obj(contentNum, () => { put(`<< /Length ${stream.length} >>\nstream\n`); put(stream); put('\nendstream'); });
      obj(imageNum, () => {
        put(`<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>\nstream\n`);
        push(pg.jpeg); put('\nendstream');
      });
    });
    obj(infoNum, () => put('<< /Creator (QGIS WebAssembly Showcase) /Producer (QGIS WebAssembly Showcase) >>'));
    const xref = len;
    put(`xref\n0 ${total}\n`);
    put('0000000000 65535 f \n');
    for (let i = 1; i < total; i++) put(`${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`);
    put(`trailer\n<< /Size ${total} /Root 1 0 R /Info ${infoNum} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(len); let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  async function exportMapImage(width, height) {
    await whenReady();
    const p = `/home/web_user/exports/showcase-map-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
    await call('canvas_export_image', { path: p, width, height });
    const r = await call('file_base64', { path: p });
    const img = new Image();
    img.src = `data:${r.mimeType || 'image/png'};base64,${r.base64}`;
    if (img.decode) { try { await img.decode(); } catch (e) { /* older decoded image still usable */ } }
    else await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; });
    return img;
  }

  async function legendItems() {
    const items = [];
    const list = await layersList();
    for (const l of list) {
      if (l.visible === false) continue;
      if (l.type === 'vector-tile') { items.push({ label: `Basemap · ${l.name}`, kind: 'swatch', color: '#e5e7eb' }); }
      else if (l.type === 'raster') { items.push({ label: l.name, kind: 'gradient', colors: ['#111827', '#9ca3af', '#f9fafb'] }); }
      else if (l.type === 'vector') {
        let st = null;
        try { st = await call('layer_style_get', { layer: l.id }); } catch (e) { /* no JSON style for this layer */ }
        const r = st?.renderer || {};
        if (r.type === 'single') {
          const sym = r.symbol || {};
          const color = sym.fill_style === 'no' ? (sym.stroke_color || sym.color) : (sym.color || sym.stroke_color || '#94a3b8');
          items.push({ label: l.name, kind: 'swatch', color: color || '#94a3b8', fill: sym.fill_style !== 'no', stroke: sym.stroke_color || sym.color });
        } else if (r.type === 'categorized') {
          const cats = (r.categories || []).filter((c) => c.enabled !== false);
          if (cats.length && cats.length <= 6) for (const c of cats) items.push({ label: `${l.name} · ${c.label ?? c.value ?? ''}`, kind: 'swatch', color: c.color || '#94a3b8' });
          else if (cats.length) items.push({ label: `${l.name} (${cats.length} classes)`, kind: 'gradient', colors: cats.slice(0, 5).map((c) => c.color || '#94a3b8') });
          else items.push({ label: l.name, kind: 'swatch', color: '#94a3b8' });
        } else if (r.type === 'graduated') {
          const ranges = (r.ranges || []).filter((c) => c.enabled !== false);
          if (ranges.length && ranges.length <= 6) for (const c of ranges) items.push({ label: `${l.name} · ${c.label ?? ''}`, kind: 'swatch', color: c.color || '#94a3b8' });
          else if (ranges.length) items.push({ label: `${l.name} (${ranges.length} classes)`, kind: 'gradient', colors: ranges.slice(0, 5).map((c) => c.color || '#94a3b8') });
          else items.push({ label: l.name, kind: 'swatch', color: '#94a3b8' });
        } else items.push({ label: l.name, kind: 'swatch', color: '#94a3b8' });
      }
      if (items.length >= 12) break;
    }
    return items;
  }

  function posterLayout({ dpi, format, aspect, legendCount }) {
    const landscape = format === 'landscape' || (format === 'auto' && aspect > 1.25);
    const pageW = Math.round((landscape ? 297 : 210) / 25.4 * dpi);
    const pageH = Math.round((landscape ? 210 : 297) / 25.4 * dpi);
    const margin = Math.round(pageW * 0.045);
    const titleSize = Math.max(24, Math.round(pageW * 0.028));
    const subSize = Math.max(12, Math.round(titleSize * 0.48));
    const headerH = titleSize + subSize + 38;
    const legendCols = 2;
    const legendRows = legendCount ? Math.ceil(legendCount / legendCols) : 0;
    const legendH = legendCount ? 34 + legendRows * 21 : 0;
    const footerH = 30;
    const availW = pageW - 2 * margin;
    const availH = Math.max(120, pageH - 2 * margin - headerH - legendH - footerH);
    const mapW = Math.min(availW, availH * aspect);
    const mapH = mapW / aspect;
    const pt = landscape ? A4_PT.landscape : A4_PT.portrait;
    return { landscape, pageW, pageH, pageWpt: pt.w, pageHpt: pt.h, margin, titleSize, subSize, headerH, legendCols, legendH, footerH, mapW: Math.floor(mapW), mapH: Math.floor(mapH), mapX: Math.round((pageW - mapW) / 2), mapY: margin + headerH };
  }

  function drawPoster({ title, subtitle, mapImage, ext, legend, layout, pageNumber = 1, pageCount = 1 }) {
    const c = document.createElement('canvas'); c.width = layout.pageW; c.height = layout.pageH;
    const ctx = c.getContext('2d');
    const { pageW, pageH, margin, titleSize, subSize, headerH, mapW, mapH, mapX, mapY } = layout;
    const accent = (window.qgisBrand && window.qgisBrand.accent) || getComputedStyle(document.documentElement).getPropertyValue('--brand-accent').trim() || '#0b0d0f';
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, pageW, pageH);
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#0f172a';
    fitFont(ctx, title || 'QGIS map', pageW - 2 * margin, titleSize, '700', 14);
    ctx.fillText(title || 'QGIS map', margin, margin + titleSize);
    ctx.fillStyle = '#475569';
    if (subtitle) { fitFont(ctx, subtitle, pageW - 2 * margin, subSize, '400', 9); ctx.fillText(subtitle, margin, margin + titleSize + subSize + 8); }
    ctx.strokeStyle = accent; ctx.lineWidth = Math.max(2, Math.round(pageW / 800)); ctx.beginPath(); ctx.moveTo(margin, margin + titleSize + subSize + 20); ctx.lineTo(pageW - margin, margin + titleSize + subSize + 20); ctx.stroke();
    if (mapImage) { ctx.drawImage(mapImage, mapX, mapY, mapW, mapH); }
    ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1; ctx.strokeRect(mapX + 0.5, mapY + 0.5, mapW - 1, mapH - 1);
    // scale bar (inside the map, bottom right)
    if (ext && mapImage) {
      const span = groundSpanMeters(ext);
      if (span > 0 && Number.isFinite(span)) {
        const nice = niceDistance(span * 0.25);
        const barPx = nice / span * mapW;
        if (barPx > 10 && barPx < mapW * 0.6) {
          const label = nice >= 1000 ? `${(nice / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} km` : `${Math.round(nice)} m`;
          const boxW = Math.max(130, barPx + 34), boxH = 44;
          const bx = mapX + mapW - boxW - 16, by = mapY + mapH - boxH - 16;
          ctx.fillStyle = 'rgba(255,255,255,.86)'; roundRectPath(ctx, bx, by, boxW, boxH, 6); ctx.fill();
          ctx.strokeStyle = 'rgba(15,23,42,.15)'; ctx.lineWidth = 1; roundRectPath(ctx, bx, by, boxW, boxH, 6); ctx.stroke();
          ctx.fillStyle = '#0f172a'; ctx.font = `600 12px ${POSTER_FONT}`; ctx.fillText(label, bx + 10, by + 17);
          const sx = bx + 10, sy = by + 28, sw = barPx, sh = 7;
          ctx.fillStyle = '#0f172a'; ctx.fillRect(sx, sy, sw, sh / 2); ctx.fillStyle = '#ffffff'; ctx.fillRect(sx, sy + sh / 2, sw, sh / 2);
          ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1; ctx.strokeRect(sx + 0.5, sy + 0.5, sw, sh);
          ctx.fillStyle = '#0f172a'; ctx.font = `400 10px ${POSTER_FONT}`; ctx.fillText('0', sx, sy + sh + 12); ctx.textAlign = 'right'; ctx.fillText(label, sx + sw, sy + sh + 12); ctx.textAlign = 'left';
        }
      }
      // north arrow (top right)
      const nx = mapX + mapW - 38, ny = mapY + 38;
      ctx.fillStyle = 'rgba(255,255,255,.86)'; ctx.beginPath(); ctx.arc(nx, ny, 22, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(15,23,42,.2)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#0f172a'; ctx.beginPath(); ctx.moveTo(nx, ny - 15); ctx.lineTo(nx + 6, ny + 5); ctx.lineTo(nx, ny + 1); ctx.lineTo(nx - 6, ny + 5); ctx.closePath(); ctx.fill();
      ctx.font = `700 12px ${POSTER_FONT}`; ctx.textAlign = 'center'; ctx.fillText('N', nx, ny + 18); ctx.textAlign = 'left';
    }
    // legend below the map
    if (legend.length) {
      const colW = (pageW - 2 * margin - 12) / layout.legendCols;
      let ly = mapY + mapH + 26;
      ctx.fillStyle = '#0f172a'; ctx.font = `700 15px ${POSTER_FONT}`; ctx.fillText('Legend', margin, ly); ly += 8;
      legend.forEach((item, i) => {
        const col = i % layout.legendCols, row = Math.floor(i / layout.legendCols);
        const x = margin + col * (colW + 12), y = ly + row * 21;
        const sw = 16, sh = 11;
        if (item.kind === 'gradient' && item.colors.length) {
          item.colors.forEach((colr, k) => { ctx.fillStyle = colr; ctx.fillRect(x + (sw * k) / item.colors.length, y, sw / item.colors.length + 0.5, sh); });
        } else { ctx.fillStyle = item.color || '#94a3b8'; ctx.fillRect(x, y, sw, sh); }
        if (item.stroke) { ctx.strokeStyle = item.stroke; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, sw - 1, sh - 1); }
        ctx.fillStyle = '#334155'; fitFont(ctx, item.label, colW - 24, 13, '400', 9); ctx.fillText(item.label, x + sw + 8, y + 10);
      });
    }
    // footer
    const foot = new Date().toISOString().slice(0, 10);
    ctx.fillStyle = '#64748b'; ctx.font = `400 11px ${POSTER_FONT}`; ctx.fillText(`Rendered with QGIS Desktop for WebAssembly · ${foot}`, margin, pageH - margin * 0.55);
    if (pageCount > 1) { ctx.textAlign = 'right'; ctx.fillText(`${pageNumber} / ${pageCount}`, pageW - margin, pageH - margin * 0.55); ctx.textAlign = 'left'; }
    return c;
  }
  function buildPrint(pane) {
    const intro = h('p', { class: 'sc-note' }, 'Turns the current QGIS map view into a print-ready poster (title, legend, scale bar, north arrow) and exports PNG or PDF. This is a page-layer convenience around the real QGIS map render; for QGIS-native layouts, atlas and vector PDF typography, use the real Layout Designer below.');
    const title = h('input', { class: 'sc-input sc-print-title', type: 'text', placeholder: 'Map title' });
    const subtitle = h('input', { class: 'sc-input sc-print-subtitle', type: 'text' });
    subtitle.value = 'Rendered with QGIS Desktop for WebAssembly';
    const format = h('select', { class: 'sc-input sc-print-format' },
      h('option', { value: 'auto' }, 'Auto (landscape if the map is wide)'),
      h('option', { value: 'portrait' }, 'A4 portrait'), h('option', { value: 'landscape' }, 'A4 landscape'));
    const dpi = h('select', { class: 'sc-input sc-print-dpi' }, h('option', { value: '150' }, '150 dpi'), h('option', { value: '200' }, '200 dpi'));
    const includeLegend = h('input', { type: 'checkbox' });
    includeLegend.checked = true;
    const previewBtn = h('button', { class: 'sc-btn small sc-print-preview', type: 'button' }, 'Preview');
    const pngBtn = h('button', { class: 'sc-btn small sc-print-png', type: 'button' }, 'Download PNG');
    const pdfBtn = h('button', { class: 'sc-btn primary sc-print-pdf', type: 'button' }, 'Download PDF');
    const posterStatus = h('div', { class: 'sc-status', role: 'status' });
    const previewHost = h('div', { class: 'sc-preview sc-print-preview-host' });
    const atlasLayer = h('select', { class: 'sc-input sc-atlas-layer' });
    const atlasField = h('select', { class: 'sc-input sc-atlas-field' });
    const atlasExpr = h('input', { class: 'sc-input sc-atlas-expr', type: 'text', placeholder: 'optional filter expression, e.g. "ISO_A3" IN (\'FRA\',\'DEU\')' });
    const atlasMax = h('input', { class: 'sc-input sc-atlas-max', type: 'number', min: '1', max: '12', value: '4' });
    const atlasBtn = h('button', { class: 'sc-btn primary sc-atlas-pdf', type: 'button' }, 'Download Atlas PDF');
    const atlasStatus = h('div', { class: 'sc-status', role: 'status' });
    const nativeBtn = (label, action) => h('button', { class: 'sc-btn small', type: 'button', onclick: () => triggerNative(action) }, label);
    const buttons = [previewBtn, pngBtn, pdfBtn, atlasBtn];
    let busy = false, titleTouched = false, projectTitle = '', atlasLayers = [];
    const refreshBtn = h('button', { class: 'sc-btn small', type: 'button' }, 'Refresh layers');

    function setBusy(on) { busy = on; for (const b of buttons) b.disabled = on || (b === atlasBtn && !atlasLayers.length); }
    async function refreshPrint() {
      try {
        await whenReady();
        const info = await call('project_info', {});
        projectTitle = info.title || '';
        if (!titleTouched) title.value = projectTitle;
        await refreshAtlasLayers(atlasLayer.value);
      } catch (e) { posterStatus.textContent = errText(e); posterStatus.className = 'sc-status sc-error'; }
    }
    function updateAtlasFields(selectField) {
      const layer = atlasLayers.find((l) => l.id === atlasLayer.value);
      const fields = layer?.fields || [];
      atlasField.replaceChildren(...(fields.length ? fields.map((f) => h('option', { value: f }, f)) : [h('option', { value: '' }, '— no fields —')]));
      if (selectField && fields.includes(selectField)) atlasField.value = selectField;
      else if (fields.includes('NAME')) atlasField.value = 'NAME';
    }
    async function refreshAtlasLayers(selectId) {
      const list = await layersList();
      atlasLayers = list.filter((l) => l.type === 'vector');
      const previous = selectId || atlasLayer.value;
      atlasLayer.replaceChildren(...(atlasLayers.length ? atlasLayers.map((l) => h('option', { value: l.id }, `${l.name} (${l.featureCount ?? '?'})`)) : [h('option', { value: '' }, '— no vector layer in the project —')]));
      if (previous && atlasLayers.some((l) => l.id === previous)) atlasLayer.value = previous;
      updateAtlasFields(atlasField.value);
      atlasBtn.disabled = !atlasLayers.length;
    }
    atlasLayer.addEventListener('change', () => updateAtlasFields());
    atlasExpr.placeholder = `optional filter expression, e.g. "ISO_A3" IN ('FRA','DEU')`;
    title.addEventListener('input', () => { titleTouched = true; });

    async function makeCurrentPoster() {
      const ext = await call('canvas_extent', {});
      const aspect = ext.width / ext.height;
      const dpiValue = Number(dpi.value);
      const legend = includeLegend.checked ? await legendItems() : [];
      const layout = posterLayout({ dpi: dpiValue, format: format.value, aspect, legendCount: legend.length });
      const mapImage = await exportMapImage(layout.mapW, layout.mapH);
      const t = title.value.trim() || projectTitle || 'QGIS map';
      return drawPoster({ title: t, subtitle: subtitle.value.trim(), mapImage, ext, legend, layout });
    }
    async function posterAction(kind) {
      if (busy) return;
      const sb = setBusy(true); posterStatus.className = 'sc-status'; posterStatus.textContent = { preview: 'Rendering preview…', png: 'Rendering PNG…', pdf: 'Rendering PDF…' }[kind];
      try {
        const canvas = await progress(`Showcase: ${kind === 'preview' ? 'preview' : kind.toUpperCase()}`, async (task) => { task.set('Rendering the current QGIS map'); return makeCurrentPoster(); });
        if (kind === 'preview') {
          previewHost.replaceChildren(h('img', { src: canvas.toDataURL('image/png'), alt: 'Poster preview' }));
        } else if (kind === 'png') {
          const bytes = bytesFromBase64(canvas.toDataURL('image/png').split(',')[1]);
          downloadBlob(bytes, `${safeName(title.value.trim() || projectTitle || 'qgis-map')}.png`, 'image/png');
        } else {
          const page = jpegBytes(canvas);
          const pt = canvas.width > canvas.height ? A4_PT.landscape : A4_PT.portrait;
          downloadBlob(pdfFromJpegs([page], pt.w, pt.h), `${safeName(title.value.trim() || projectTitle || 'qgis-map')}.pdf`, 'application/pdf');
        }
        posterStatus.textContent = kind === 'preview' ? 'Preview generated.' : 'Downloaded.'; posterStatus.className = 'sc-status sc-ok';
      } catch (e) { posterStatus.textContent = errText(e); posterStatus.className = 'sc-status sc-error'; }
      finally { setBusy(false); }
    }
    previewBtn.addEventListener('click', () => posterAction('preview'));
    pngBtn.addEventListener('click', () => posterAction('png'));
    pdfBtn.addEventListener('click', () => posterAction('pdf'));

    async function atlasAction() {
      if (busy) return;
      const layer = atlasLayers.find((l) => l.id === atlasLayer.value);
      if (!layer) { atlasStatus.textContent = 'Choose a vector layer.'; atlasStatus.className = 'sc-status sc-error'; return; }
      const field = atlasField.value;
      const max = Math.min(12, Math.max(1, Number(atlasMax.value) || 1));
      setBusy(true); atlasStatus.className = 'sc-status'; atlasStatus.textContent = 'Generating atlas…';
      const orig = await call('canvas_extent', {});
      try {
        const params = { layer: layer.id, geometry: true, limit: max };
        if (atlasExpr.value.trim()) params.expression = atlasExpr.value.trim();
        if (field) params.fields = [field];
        const fc = await call('layer_features', params);
        const feats = fc.features || [];
        if (!feats.length) throw new Error('no features match the atlas selection');
        const aspect = orig.width / orig.height;
        const dpiValue = Number(dpi.value);
        const legend = includeLegend.checked ? await legendItems() : [];
        const layout = posterLayout({ dpi: dpiValue, format: format.value, aspect, legendCount: legend.length });
        const baseTitle = title.value.trim() || projectTitle || 'QGIS map';
        const baseSubtitle = subtitle.value.trim();
        const pages = [];
        for (let i = 0; i < feats.length; i++) {
          const f = feats[i];
          let b = bboxOfFeature(f.geometry);
          if (!b) throw new Error(`feature ${i + 1} has no usable geometry`);
          let w = b.maxX - b.minX, h = b.maxY - b.minY;
          if (!(w > 0) && !(h > 0)) { const s = /4326|CRS84/i.test(layer.crs || '') ? 0.5 : 10000; w = s; h = s; }
          if (!(w > 0)) w = h * 0.2; if (!(h > 0)) h = w * 0.2;
          const padX = w * 0.12, padY = h * 0.12;
          const xmin = b.minX - padX, xmax = b.maxX + padX, ymin = b.minY - padY, ymax = b.maxY + padY;
          await setExtentAndWait({ xmin, ymin, xmax, ymax, crs: layer.crs || orig.crs });
          const ext = await call('canvas_extent', {});
          const mapImage = await exportMapImage(layout.mapW, layout.mapH);
          const label = field && f.properties ? f.properties[field] : '';
          const pageTitle = label !== undefined && label !== null && String(label) !== '' ? `${baseTitle} — ${String(label)}` : baseTitle;
          pages.push(drawPoster({ title: pageTitle, subtitle: baseSubtitle, mapImage, ext, legend, layout, pageNumber: i + 1, pageCount: feats.length }));
          atlasStatus.textContent = `Rendering page ${i + 1} of ${feats.length}…`;
        }
        const jpegs = pages.map((p) => jpegBytes(p));
        downloadBlob(pdfFromJpegs(jpegs, layout.pageWpt, layout.pageHpt), `${safeName(baseTitle)}-atlas.pdf`, 'application/pdf');
        previewHost.replaceChildren(h('img', { src: pages[0].toDataURL('image/png'), alt: 'Atlas preview' }));
        atlasStatus.textContent = `Downloaded ${pages.length} page${pages.length === 1 ? '' : 's'}.`; atlasStatus.className = 'sc-status sc-ok';
      } catch (e) { atlasStatus.textContent = errText(e); atlasStatus.className = 'sc-status sc-error'; }
      finally {
        await setExtentAndWait({ xmin: orig.xmin, ymin: orig.ymin, xmax: orig.xmax, ymax: orig.ymax, crs: orig.crs }).catch(() => {});
        setBusy(false);
      }
    }
    atlasBtn.addEventListener('click', atlasAction);
    refreshBtn.addEventListener('click', () => refreshPrint());

    pane.append(
      intro,
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'Poster (page-layer quick print)'),
        h('div', { class: 'sc-field' }, h('label', { class: 'sc-label' }, 'Title'), title),
        h('div', { class: 'sc-field' }, h('label', { class: 'sc-label' }, 'Subtitle'), subtitle),
        h('div', { class: 'sc-inline' }, format, dpi),
        h('label', { class: 'sc-checkline' }, includeLegend, ' include a legend of the visible layers'),
        h('div', { class: 'sc-actions' }, previewBtn, pngBtn, pdfBtn, posterStatus),
        previewHost),
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'Atlas (one page per feature)'),
        h('p', { class: 'sc-note' }, 'Frames each selected feature in turn, renders the QGIS map and adds one PDF page per feature (multi-part features use their largest polygon, so overseas territories do not shrink the main map). The QGIS view is restored afterwards. Use the World Atlas or any vector layer with a name field.'),
        h('div', { class: 'sc-inline' }, atlasLayer, refreshBtn),
        h('div', { class: 'sc-inline' }, atlasField, atlasMax),
        atlasExpr,
        h('div', { class: 'sc-actions' }, atlasBtn, atlasStatus)),
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'QGIS-native Layout Designer'),
        h('p', { class: 'sc-note' }, 'The quick poster above is the page layer composing the QGIS-rendered map. The real QGIS layout engine \u2014 map items, legends, scale bars, multiple pages, atlas and vector PDF typography \u2014 is available from Project \u2192 Print Layouts. These buttons close the panel and open it.'),
        h('div', { class: 'sc-actions' }, nativeBtn('New print layout', 'mActionNewPrintLayout'), nativeBtn('Layout manager', 'mActionShowLayoutManager'))),
    );
    refreshPrint();
    pane._refresh = () => refreshPrint();
  }
  const PY_EXAMPLES = [
    { label: 'Layer inventory', code: 'from qgis.core import QgsProject\n[(l.name(), l.featureCount()) for l in QgsProject.instance().mapLayers().values()]' },
    { label: 'Evaluate a QGIS expression', code: "from qgis.core import QgsExpression\nQgsExpression('1 + 1').evaluate()" },
    { label: 'Buffer with Processing', code: "import processing\nfrom qgis.core import QgsProject\nlayers = QgsProject.instance().mapLayersByName('Countries')\nlayer = layers[0] if layers else next(iter(QgsProject.instance().mapLayers().values()))\nres = processing.run('native:buffer', {'INPUT': layer, 'DISTANCE': 2, 'SEGMENTS': 8, 'OUTPUT': 'TEMPORARY_OUTPUT'})\nres['OUTPUT'].name()" },
    { label: 'Select features by expression', code: "from qgis.core import QgsProject\nlayers = QgsProject.instance().mapLayersByName('Countries')\nlayer = layers[0] if layers else next(iter(QgsProject.instance().mapLayers().values()))\nlayer.selectByExpression('$area > 0')\nlayer.selectedFeatureCount()" },
  ];
  function buildPython(pane) {
    const intro = h('p', { class: 'sc-note' }, 'Runs PyQGIS-style Python in the page. The qgis.core / processing compatibility layer drives this QGIS instance synchronously through the same bridge tools; the first run loads Pyodide from the CDN named by the preset\u2019s python.indexUrl, so it needs network access. This is the page\u2019s Python runtime, not QGIS\u2019 embedded Python (that is disabled in this build).');
    const example = h('select', { class: 'sc-input sc-py-example' }, ...PY_EXAMPLES.map((ex, i) => h('option', { value: String(i) }, ex.label)));
    const code = h('textarea', { class: 'sc-input sc-code', rows: '9', spellcheck: 'false', placeholder: '# PyQGIS code, then the value of the last expression is returned' });
    const runBtn = h('button', { class: 'sc-btn primary sc-py-run', type: 'button' }, 'Run Python');
    const status = h('div', { class: 'sc-status', role: 'status' });
    const out = h('pre', { class: 'sc-output', hidden: true });
    code.value = PY_EXAMPLES[0].code;
    example.addEventListener('change', () => { code.value = PY_EXAMPLES[Number(example.value)]?.code || ''; });
    async function run() {
      const src = code.value.trim();
      if (!src || runBtn.disabled) return;
      runBtn.disabled = true; status.className = 'sc-status'; status.textContent = 'Running Python\u2026'; out.hidden = true;
      try {
        const r = await progress('Python: running code', async (task) => { task.set('Loading Pyodide / running code'); return call('python_run', { code: src }); });
        const value = r?.result;
        out.textContent = typeof value === 'string' ? value : value === undefined ? 'None' : JSON.stringify(value, null, 2);
        out.hidden = false; status.textContent = 'Done.'; status.className = 'sc-status sc-ok';
        refreshPlugins();
      } catch (e) { out.hidden = false; out.textContent = errText(e); status.textContent = 'Python failed.'; status.className = 'sc-status sc-error'; }
      finally { runBtn.disabled = false; }
    }
    runBtn.addEventListener('click', run);
    code.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); } });
    const pluginList = h('div', { class: 'sc-plugin-list' });
    const source = h('input', { class: 'sc-input sc-plugin-source', type: 'text', placeholder: 'plugin directory URL with files.json, .zip URL, or /cloud/\u2026 path' });
    const loadBtn = h('button', { class: 'sc-btn', type: 'button' }, 'Load plugin');
    const refreshBtn = h('button', { class: 'sc-btn', type: 'button' }, 'Refresh');
    const pluginStatus = h('div', { class: 'sc-status', role: 'status' });
    const runtime = h('div', { class: 'sc-note' });
    async function refreshPlugins() {
      try {
        const list = await call('python_plugins', { action: 'list' });
        const plugins = Array.isArray(list) ? list : (list?.plugins || list?.items || []);
        runtime.textContent = window.qgisPython?.ready ? 'Python runtime: ready.' : 'Python runtime: not loaded yet (the first Run loads it).';
        pluginList.replaceChildren(...(plugins.length ? plugins.map((p) => h('div', { class: 'sc-plugin' },
          h('b', {}, p.metadata?.name || p.id || 'plugin'),
          h('span', { class: 'sc-credit' }, `${p.id || ''}${p.metadata?.version ? ` · ${p.metadata.version}` : ''} · ${p.ok ? 'loaded' : 'not started'}`),
        )) : [h('p', { class: 'sc-note' }, 'No Python plugins loaded yet.')]));
        return plugins;
      } catch (e) { runtime.textContent = errText(e); return []; }
    }
    loadBtn.addEventListener('click', async () => {
      const src = source.value.trim(); if (!src || loadBtn.disabled) return;
      loadBtn.disabled = true; pluginStatus.className = 'sc-status'; pluginStatus.textContent = 'Loading plugin\u2026';
      try {
        const r = await progress('Python: load plugin', async () => call('python_plugins', { action: 'load', source: src }));
        pluginStatus.textContent = `Loaded ${r?.metadata?.name || r?.id || src}.`; pluginStatus.className = 'sc-status sc-ok';
        source.value = ''; await refreshPlugins();
      } catch (e) { pluginStatus.textContent = errText(e); pluginStatus.className = 'sc-status sc-error'; }
      finally { loadBtn.disabled = false; }
    });
    refreshBtn.addEventListener('click', refreshPlugins);
    pane.append(
      intro,
      h('div', { class: 'sc-card' }, h('div', { class: 'sc-section-title' }, 'Python console'), example, code,
        h('div', { class: 'sc-actions' }, runBtn, status), out),
      h('div', { class: 'sc-card' }, h('div', { class: 'sc-section-title' }, 'Python plugins'), runtime,
        pluginList, h('div', { class: 'sc-inline' }, source), h('div', { class: 'sc-actions' }, loadBtn, refreshBtn, pluginStatus)),
    );
    refreshPlugins();
    pane._refresh = () => { if (window.qgisPython?.ready) refreshPlugins(); };
  }
  function buildTour(pane) {
    const intro = h('p', { class: 'sc-note' }, 'This page is not a web map with a QGIS logo: the original QGIS desktop application is running in the browser. This panel is the web layer around it. Close the panel and use the real QGIS menus and dialogs; the buttons below trigger existing QGIS actions for you (they close this panel first).');
    const status = h('div', { class: 'sc-status', role: 'status' });
    const buttons = (items) => h('div', { class: 'sc-actions sc-tour-actions' }, ...items.map(([label, action, title]) => h('button', { class: 'sc-btn small', type: 'button', title, onclick: () => triggerNative(action) }, label)));
    async function openProject(path, name) {
      status.className = 'sc-status'; status.textContent = `Opening ${name}\u2026`;
      try {
        await progress(`Showcase: open ${name}`, async (task) => { task.set(name); return call('project_open', { path }); });
        status.textContent = `Opened ${name}.`; status.className = 'sc-status sc-ok';
      } catch (e) { status.textContent = errText(e); status.className = 'sc-status sc-error'; }
    }
    pane.append(
      intro,
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'The real QGIS UI'),
        h('p', { class: 'sc-note' }, 'The QGIS window behind this panel has the original menus, Layers panel, attribute table, symbology and labeling dialogs, expression builder, data source manager and print layout designer. These actions need an active layer for table/selection/editing: click its row in the Layers panel first (the project opens with one already active).'),
        buttons([
          ['Attribute table', 'mActionOpenTable', 'QGIS Layer \u2192 Open Attribute Table'],
          ['Select by expression', 'mActionSelectByExpression', 'QGIS Layer \u2192 Select by Expression'],
          ['Toggle editing', 'mActionToggleEditing', 'QGIS Layer \u2192 Toggle Editing'],
          ['Data source manager', 'mActionDataSourceManager', 'QGIS Layer \u2192 Data Source Manager'],
          ['Project properties', 'mActionProjectProperties', 'QGIS Project \u2192 Properties'],
          ['New print layout', 'mActionNewPrintLayout', 'QGIS Project \u2192 New Print Layout'],
          ['Layout manager', 'mActionShowLayoutManager', 'QGIS Project \u2192 Layout Manager'],
        ]),
        status,
      ),
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'Sample projects'),
        h('p', { class: 'sc-note' }, 'Open a project from this site in the real QGIS window. The World Atlas already has OpenFreeMap Liberty as its basemap and transparent, colour-bordered countries.'),
        h('div', { class: 'sc-actions' },
          h('button', { class: 'sc-btn small', type: 'button', onclick: () => openProject('/qgis/share/demo/world.qgs', 'the world demo') }, 'Open the world demo'),
          h('button', { class: 'sc-btn small', type: 'button', onclick: () => openProject(asset('demo/atlas.qgs'), 'the World Atlas') }, 'Open the World Atlas'),
        ),
      ),
      h('div', { class: 'sc-card' },
        h('div', { class: 'sc-section-title' }, 'Why this is QGIS'),
        h('ul', { class: 'sc-bullets' },
          h('li', {}, 'The original QGIS 4.2.3 C++/Qt application \u2014 GDAL/OGR, PROJ, GEOS, the parallel map renderer and the Qt Widgets desktop UI \u2014 is compiled to WebAssembly.'),
          h('li', {}, 'The workspace, share links, query data sources, the agent and this Showcase are the page layer; QGIS sees only files and tool calls.'),
          h('li', {}, '370 native Processing algorithms are already exposed by the bridge. The desktop Processing toolbox belongs to QGIS\u2019 embedded Python build, which is off here; the Showcase Processing panel is the bridge\u2019s native-algorithm surface.'),
          h('li', {}, 'The Python tab runs PyQGIS-style code through Pyodide and a compatibility layer; it is a page-level runtime, not QGIS\u2019 CPython.'),
          h('li', {}, 'Files and projects stay in this browser tab unless you mount cloud storage or share a link.'),
        ),
        h('button', { class: 'sc-btn', type: 'button', onclick: () => { ws()?.close(); } }, 'Close this panel and explore QGIS'),
      ),
    );
  }

  // ------------------------------------------------------------------ QGIS Hub: featured community projects
  // The list is a locally bundled manifest (demo/hub/hub.json). The projects are real QGIS Hub downloads:
  // their .qgz is extracted from the GeoPackage and both files are kept together so the relative data source
  // paths in the project resolve. Opening one is just the page's download tool + project_open (and an optional
  // existing QGIS action such as the Temporal Controller); no QGIS code or plugin is changed.
  function loadHubManifest() {
    if (hub.manifest) return Promise.resolve(hub.manifest);
    if (hub.loading) return hub.loading;
    hub.loading = fetch(asset('demo/hub/hub.json'), { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw new Error(`QGIS Hub list: HTTP ${r.status}`);
        return r.json();
      })
      .then((m) => {
        if (!Array.isArray(m.projects)) throw new Error('QGIS Hub list: no projects');
        hub.manifest = m;
        hub.projects = m.projects;
        return m;
      })
      .catch((e) => { hub.loading = null; throw e; });
    return hub.loading;
  }

  function hubShareUrl(entry) {
    const url = new URL(location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('hub', entry.id);
    const preset = window.qgisPreset?.name;
    if (preset && preset !== 'default') url.searchParams.set('preset', preset);
    return url.href;
  }

  async function copyHubLink(entry, statusEl) {
    const url = hubShareUrl(entry);
    let copied = false;
    try { await navigator.clipboard.writeText(url); copied = true; } catch (e) { /* clipboard can be denied */ }
    if (!copied) window.prompt('Copy this QGIS Hub link', url);
    else notify('QGIS Hub', `Copied the direct link to ${entry.title}.`, 'success', 12);
    if (statusEl) {
      statusEl.className = 'sc-status';
      statusEl.textContent = copied ? 'Direct link copied.' : 'Copy the link from the dialog if it did not copy automatically.';
    }
  }

  function setHubButtonsDisabled(disabled) {
    for (const el of document.querySelectorAll('.sc-hub-open, .sc-hub-copy')) el.disabled = disabled;
  }

  function buildHubCard(entry) {
    const status = h('div', { class: 'sc-status sc-hub-status', role: 'status' });
    const open = h('button', {
      class: 'sc-btn primary small sc-hub-open', type: 'button',
      onclick: () => openHubProject(entry, status),
    }, 'Open in QGIS');
    const copy = h('button', {
      class: 'sc-btn small sc-hub-copy', type: 'button',
      onclick: () => copyHubLink(entry, status),
    }, 'Copy link');
    return h('div', { class: 'sc-hub-card', 'data-hub-id': entry.id },
      h('img', { class: 'sc-hub-thumb', src: asset(entry.thumbnail), alt: `${entry.title} thumbnail`, loading: 'lazy' }),
      h('div', { class: 'sc-hub-body' },
        h('div', { class: 'sc-hub-title' }, entry.title),
        h('div', { class: 'sc-hub-meta' }, `${entry.creator} · QGIS Hub · ${String(entry.uploaded || '').slice(0, 4)}`),
        h('p', { class: 'sc-note' }, entry.summary),
        h('div', { class: 'sc-hub-tags' }, ...(entry.tags || []).map((tag) => h('span', { class: 'sc-hub-tag' }, tag))),
        h('div', { class: 'sc-hub-actions' },
          open, copy,
          h('a', { class: 'sc-hub-link', href: entry.hub, target: '_blank', rel: 'noopener' }, 'QGIS Hub ↗'),
        ),
        status,
        h('div', { class: 'sc-hub-credit' }, entry.credit),
      ),
    );
  }

  async function openHubProject(entry, statusEl) {
    if (hub.busy) return;
    hub.busy = true;
    setHubButtonsDisabled(true);
    const status = statusEl || hub.status;
    const say = (text, cls = 'sc-status') => { if (status) { status.className = cls; status.textContent = text; } };
    say('Preparing…');
    try {
      const info = await progress(`QGIS Hub: ${entry.title}`, async (task) => {
        await whenReady();
        const dir = `/home/web_user/qgis-hub/${entry.id}`;
        task.set(`Downloading ${entry.title}`);
        for (const f of entry.assets || []) {
          task.set(f.name);
          await call('download', { url: asset(f.path), path: `${dir}/${f.name}` });
        }
        task.set('Opening in QGIS');
        const projectName = (entry.projectName || entry.project || 'project.qgz').split('/').pop();
        return call('project_open', { path: `${dir}/${projectName}` });
      });
      if (entry.after) {
        // e.g. mActionTemporalController for the wildfire time series; a missing action does not lose the project
        try { await call('ui_trigger_action', { id: entry.after }); } catch (e) { /* optional */ }
      }
      hub.lastOpened = entry.id;
      window.qgisShowcase.lastHub = entry.id;
      say(`Opened ${entry.title}${info && info.layerCount != null ? ` (${info.layerCount} layers)` : ''}.`, 'sc-status sc-ok');
      notify('QGIS Hub', `${entry.title} opened in QGIS.`, 'success', 8);
      if (ws()?.close) ws().close();
    } catch (e) {
      say(errText(e), 'sc-status sc-error');
    } finally {
      hub.busy = false;
      setHubButtonsDisabled(false);
    }
  }

  async function openHub(id) {
    try {
      const manifest = await loadHubManifest();
      const entry = manifest.projects.find((p) => p.id === id);
      window.qgisShowcase.show('hub');
      if (!entry) {
        if (hub.status) {
          hub.status.className = 'sc-status sc-error';
          hub.status.textContent = `No featured QGIS Hub project "${id}".`;
        }
        return;
      }
      await openHubProject(entry, hub.status);
    } catch (e) {
      window.qgisShowcase.show('hub');
      if (hub.status) {
        hub.status.className = 'sc-status sc-error';
        hub.status.textContent = errText(e);
      }
    }
  }

  function buildHub(pane) {
    const intro = h('p', { class: 'sc-note' }, 'Complex real projects from QGIS Hub, the community resource repository. A cartographic portfolio, native charts, a Temporal Controller time series and vector art; the Hub has hundreds more.');
    const status = h('div', { class: 'sc-status', role: 'status' });
    hub.status = status;
    const list = h('div', { class: 'sc-hub-list' });
    const info = h('div', { class: 'sc-card' },
      h('div', { class: 'sc-section-title' }, 'QGIS Hub community projects'),
      h('p', { class: 'sc-note' }, 'A small curated selection, bundled locally so they open without a CORS proxy. Each project keeps its creator credit and data attribution. QGIS Hub content is licensed CC BY-SA 3.0; these projects were saved by older QGIS releases, so QGIS may show its older-project warning. Opening one replaces the current project and closes this panel.'),
      h('div', { class: 'sc-hub-meta' },
        h('a', { class: 'sc-hub-link', href: 'https://hub.qgis.org/geopackages/', target: '_blank', rel: 'noopener' }, 'Browse all GeoPackage projects on QGIS Hub ↗'),
      ),
    );
    pane.append(intro, info, status, list);
    loadHubManifest().then((manifest) => {
      if (!status.textContent) status.textContent = `${hub.projects.length} featured projects. Open one to hand it to QGIS; its direct link can be copied from the card.`;
      for (const entry of hub.projects) list.append(buildHubCard(entry));
    }).catch((e) => {
      status.className = 'sc-status sc-error';
      status.textContent = errText(e);
    });
  }

  const TABS = [
    { id: 'processing', label: 'Processing', build: buildProcessing },
    { id: 'data', label: 'Data', build: buildData },
    { id: 'print', label: 'Print', build: buildPrint },
    { id: 'python', label: 'Python', build: buildPython },
    { id: 'hub', label: 'QGIS Hub', build: buildHub },
    { id: 'tour', label: 'Tour', build: buildTour },
  ];

  function ensureTab(id) {
    if (!state.panes.has(id)) {
      const def = TABS.find((t) => t.id === id);
      const pane = h('div', { class: 'sc-pane', 'data-pane': id });
      state.panes.set(id, pane);
      state.bodyEl.append(pane);
      try { def.build(pane); } catch (e) { pane.append(h('p', { class: 'sc-status sc-error' }, errText(e))); }
    }
    return state.panes.get(id);
  }
  function selectTab(id) {
    if (!TABS.some((t) => t.id === id)) id = 'processing';
    state.active = id;
    for (const t of TABS) {
      const b = state.tabsEl.querySelector(`[data-tab="${t.id}"]`);
      if (b) b.setAttribute('aria-selected', String(t.id === id));
    }
    if (!state.viewEl) return;
    for (const t of TABS) {
      if (t.id === id) {
        const pane = ensureTab(id);
        pane.hidden = false;
        pane._refresh?.();
      } else {
        const pane = state.panes.get(t.id);
        if (pane) pane.hidden = true;
      }
    }
  }

  function build(viewEl) {
    state.viewEl = viewEl;
    state.tabsEl = h('div', { class: 'sc-tabs', role: 'tablist' });
    for (const t of TABS) {
      const btn = h('button', { class: 'sc-tab', type: 'button', role: 'tab', 'data-tab': t.id, 'aria-selected': 'false', onclick: () => selectTab(t.id) }, t.label);
      state.tabsEl.append(btn);
    }
    state.bodyEl = h('div', { class: 'sc-body' });
    viewEl.append(h('div', { class: 'sc-root' }, h('div', { class: 'sc-head' }, h('b', {}, 'Showcase'), h('span', { class: 'sc-head-note' }, 'real QGIS work in the page')), state.tabsEl, state.bodyEl));
  }
  function onShow() {
    if (!state.panes.size) selectTab(state.active);
    else if (state.bodyEl) {
      const pane = state.panes.get(state.active);
      if (pane?._refresh) pane._refresh();
    }
  }

  function init() {
    const workspace = window.qgisWorkspace;
    if (!workspace?.registerView) return;
    const api = workspace.registerView({ id: 'showcase', title: 'Showcase: Processing, data, print, Python', icon: I.grid, order: 30, render: build, onShow });
    window.qgisShowcase = {
      show: (tab) => {
        if (tab) state.active = tab;
        if (workspace.view !== 'showcase') workspace.showView('showcase');
        if (tab || !state.panes.size) selectTab(state.active);
        if (!workspace.isOpen) workspace.open();
      },
      openHub,
      tab: () => state.active,
      selectTab,
      lastHub: null,
    };
    const params = new URLSearchParams(location.search);
    const requested = params.get('showcase');
    const hubId = params.get('hub');
    if (requested || hubId) {
      // wait for the loading page to leave so the Showcase never calls tooling while QGIS is still settling;
      // ?hub=<id> opens the QGIS Hub view and starts that project (the shareable direct link on each card).
      const open = () => {
        const loading = document.getElementById('loading');
        if (loading && !loading.classList.contains('hidden')) { setTimeout(open, 150); return; }
        if (hubId) window.qgisShowcase.openHub(hubId);
        else window.qgisShowcase.show(requested);
      };
      setTimeout(open, 0);
    }
  }

  if (window.qgisWorkspace?.el) init(); else document.addEventListener('ws-ready', init, { once: true });
})();
