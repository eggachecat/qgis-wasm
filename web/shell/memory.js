/*
 * memory.js — the 4 GiB WebAssembly heap (docs/02 §2.7).
 *
 * QGIS, Qt, GDAL and every thread share one wasm32 linear memory (512 MiB at start, 4 GiB hard limit, it never
 * shrinks). This module makes that visible and survivable:
 *   - listens to render errors and QGIS log messages for out-of-memory signs; on the first one it purges the caches
 *     through the `memory_purge` bridge tool and announces the event so the workspace can tell the user;
 *   - polls `memory_stats` and warns once (every few minutes) when the bytes IN USE (mimalloc's commit, not the
 *     reserved wasm heap) pass 85 % of the 4 GiB limit;
 *   - exposes window.qgisMemory = { stats(), refresh(), purge(reason), usedBytes() } for the Debug view and the tests.
 *
 * Events on window: "qgis-memory" with detail { phase: 'oom' | 'low' | 'purged' | 'purge-failed' | 'purge-skipped', … }.
 */
(function () {
  'use strict';

  const LIMIT = 4 * 1024 * 1024 * 1024;
  const WARN_AT = 0.85;
  const PURGE_COOLDOWN = 30 * 1000;
  const WARN_EVERY = 5 * 60 * 1000;
  let stats = null, lastPurge = 0, lastWarn = 0, timer = 0;

  const fire = (phase, detail) => {
    try { window.dispatchEvent(new CustomEvent('qgis-memory', { detail: { phase, stats, ...detail } })); } catch (e) { /* ignore */ }
  };
  // in use = mimalloc's committed bytes. heapBytes is the wasm linear-memory reservation: after a spike or an XYZ
  // raster layer it can sit near 4 GiB while most of it is free (it never shrinks) — warning on that number is a false alarm
  const usedBytes = (s) => Number(s && s.commitBytes) || 0;

  async function refresh() {
    if (!window.qgis || !window.qgis.call) return null;
    try {
      const s = await window.qgis.call('memory_stats', {});
      stats = s;
      const used = usedBytes(s);
      if (used >= WARN_AT * LIMIT && Date.now() - lastWarn > WARN_EVERY) {
        lastWarn = Date.now();
        fire('low', { used, limit: LIMIT, heapBytes: Number(s.heapBytes) || 0 });
      }
      return s;
    } catch (e) { return null; } // not ready yet, or the tab is in a bad state
  }

  async function purge(reason = 'manual') {
    if (!window.qgis || !window.qgis.call) return null;
    // the cooldown only protects the automatic out-of-memory purge; a click must always do something
    if (reason === 'oom' && Date.now() - lastPurge < PURGE_COOLDOWN) { fire('purge-skipped', { reason }); return null; }
    lastPurge = Date.now();
    try {
      const res = await window.qgis.call('memory_purge', {});
      const before = res.before || {}, after = res.after || stats || {};
      stats = after;
      // freedBytes: the caches actually dropped (the heap reservation never shrinks, and commit may not either)
      const gdalFreed = Math.max(0, (Number(before.gdalsCacheBytes) || 0) - (Number(after.gdalsCacheBytes) || 0));
      const commitFreed = Math.max(0, (Number(before.commitBytes) || 0) - (Number(after.commitBytes) || 0));
      const freedBytes = Math.max(gdalFreed, commitFreed, Number(res.freedBytes) || 0);
      const used = usedBytes(after);
      fire('purged', { reason, freedBytes, gdalFreedBytes: gdalFreed, commitFreedBytes: commitFreed,
        pixmapCacheCleared: res.pixmapCacheCleared !== false, used, limit: LIMIT, heapBytes: Number(after.heapBytes) || 0 });
      if (used < WARN_AT * LIMIT) fire('recovered', { used, limit: LIMIT, heapBytes: Number(after.heapBytes) || 0 });
      return res;
    } catch (e) {
      fire('purge-failed', { reason, error: String(e && e.message || e) });
      return null;
    }
  }

  // an out-of-memory sign: purge once and let the workspace say what happened
  async function oom(message, extra = {}) {
    const text = String(message || '');
    if (!/insufficient memory|out of memory|cannot enlarge memory|failed to grow memory/i.test(text)) return;
    await purge('oom');
    fire('oom', { message: text.slice(0, 220), ...extra });
  }

  function attach() {
    const qgis = window.qgis;
    if (!qgis || typeof qgis.on !== 'function') { setTimeout(attach, 100); return; }
    qgis.on('render.error', (p) => { if (p) oom(p.error, { layer: p.name || p.layer || '' }); });
    qgis.on('log', (p) => { if (p) oom(p.message, { tag: p.tag || '' }); });
    qgis.on('ready', () => {
      refresh();
      if (!timer) timer = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 15000);
    });
  }

  window.qgisMemory = { stats: () => stats, refresh, purge, limit: LIMIT, usedBytes: (s) => usedBytes(s || stats || {}) };
  attach();
})();
