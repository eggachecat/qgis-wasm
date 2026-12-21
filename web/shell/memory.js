/*
 * memory.js — the 4 GiB WebAssembly heap (docs/02 §2.7).
 *
 * QGIS, Qt, GDAL and every thread share one wasm32 linear memory (512 MiB at start, 4 GiB hard limit, it never
 * shrinks). This module makes that visible and survivable:
 *   - listens to render errors and QGIS log messages for out-of-memory signs; on the first one it purges the caches
 *     through the `memory_purge` bridge tool and announces the event so the workspace can tell the user;
 *   - polls `memory_stats` and warns once (every few minutes) when the heap passes 85 % of the limit;
 *   - exposes window.qgisMemory = { stats(), refresh(), purge(reason) } for the Debug view and the tests.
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
  const usedBytes = (s) => Math.max(Number(s && s.commitBytes) || 0, Number(s && s.heapBytes) || 0);

  async function refresh() {
    if (!window.qgis || !window.qgis.call) return null;
    try {
      const s = await window.qgis.call('memory_stats', {});
      stats = s;
      const used = usedBytes(s);
      if (used >= WARN_AT * LIMIT && Date.now() - lastWarn > WARN_EVERY) {
        lastWarn = Date.now();
        fire('low', { used, limit: LIMIT });
      }
      return s;
    } catch (e) { return null; } // not ready yet, or the tab is in a bad state
  }

  async function purge(reason = 'manual') {
    if (!window.qgis || !window.qgis.call) return null;
    if (Date.now() - lastPurge < PURGE_COOLDOWN) { fire('purge-skipped', { reason }); return null; }
    lastPurge = Date.now();
    try {
      const res = await window.qgis.call('memory_purge', {});
      stats = res.after || stats;
      fire('purged', { reason, freedBytes: Number(res.freedBytes) || 0 });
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

  window.qgisMemory = { stats: () => stats, refresh, purge, limit: LIMIT };
  attach();
})();
