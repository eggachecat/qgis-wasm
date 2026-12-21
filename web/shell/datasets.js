/*
 * datasets.js — public datasets by URL (the page layer owns URLs; QGIS sees files).
 *
 *   window.qgisDatasets.normalize(url)  the URL that actually serves the bytes: GitHub file pages (…/blob/<ref>/<path>)
 *                                       and GitLab /-/blob/ pages become their raw form, gist pages their /raw form.
 *                                       This is what lets a user paste the link from the browser's address bar.
 *   window.qgisDatasets.nameOf(url)     a file name for the virtual filesystem
 *   window.qgisDatasets.formatOf(url, contentType)   'geojson' | 'gpkg' | 'kml' | 'csv' | 'zip' | 'tif' | …
 *   window.qgisDatasets.hint(url)       a sentence when the URL is a web page, not a file (e.g. a repository home)
 *
 * Used by the shell's `download` and `import_url` tools, the `layers_add` wrapper and `?add=` links.
 */
(function () {
  'use strict';

  function normalize(input) {
    let url;
    try { url = new URL(String(input || '').trim()); } catch (e) { return String(input || '').trim(); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return url.href;
    const host = url.hostname.toLowerCase();

    // github.com/<owner>/<repo>/blob/<ref>/<path> → raw.githubusercontent.com (the same for /raw/)
    if (host === 'github.com') {
      const m = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/.exec(url.pathname);
      if (m) {
        url.searchParams.delete('raw');
        url.hostname = 'raw.githubusercontent.com';
        url.pathname = `/${m[1]}/${m[2]}/${m[3]}/${m[4]}`;
        return url.href;
      }
      return url.href; // a repository page: hint() tells the user what to copy instead
    }
    // gist.github.com/<user>/<id> → gist.githubusercontent.com/<user>/<id>/raw
    if (host === 'gist.github.com') {
      const m = /^\/([^/]+)\/([0-9a-f]+)\/*$/.exec(url.pathname);
      if (m) return `https://gist.githubusercontent.com/${m[1]}/${m[2]}/raw`;
      return url.href;
    }
    // gitlab.com/<group>/<project>/-/blob/<ref>/<path> → /-/raw/
    if (host === 'gitlab.com') {
      const m = /^(.+)\/-\/blob\/([^/]+)\/(.+)$/.exec(url.pathname);
      if (m) { url.pathname = `${m[1]}/-/raw/${m[2]}/${m[3]}`; return url.href; }
    }
    return url.href;
  }

  function nameOf(input) {
    try {
      const p = new URL(normalize(input)).pathname;
      return decodeURIComponent(p.split('/').filter(Boolean).pop() || '') || 'dataset';
    } catch (e) { return 'dataset'; }
  }

  function formatOf(input, contentType = '') {
    let path = String(input);
    try { path = new URL(normalize(input)).pathname; } catch (e) { /* not a URL */ }
    const ext = ((path.toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1]) || '';
    if (['geojson', 'json', 'topojson'].includes(ext)) return 'geojson';
    if (['gpkg', 'sqlite', 'db'].includes(ext)) return 'gpkg';
    if (['kml', 'kmz'].includes(ext)) return 'kml';
    if (['csv', 'tsv'].includes(ext)) return 'csv';
    if (['shp', 'dbf', 'shx', 'prj'].includes(ext)) return 'shp';
    if (ext === 'zip') return 'zip';
    if (['tif', 'tiff'].includes(ext)) return 'tif';
    if (/geo\+json|application\/json/i.test(contentType)) return 'geojson';
    if (/csv/i.test(contentType)) return 'csv';
    return ext || 'file';
  }

  function hint(input) {
    const s = String(input || '').trim();
    if (/^https?:\/\/(www\.)?github\.com\/[^/]+\/[^/]+\/?$/i.test(s))
      return 'That is a repository page. Open a file, copy its link (…/blob/… links are turned into the raw file) or use a raw.githubusercontent.com URL.';
    if (/^https?:\/\/github\.com\/[^/]+\/[^/]+\/tree\//i.test(s))
      return 'That is a folder page. Open a file and copy its link (…/blob/… links are turned into the raw file).';
    return '';
  }

  window.qgisDatasets = { normalize, nameOf, formatOf, hint };
})();
