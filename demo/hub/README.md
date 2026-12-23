# Featured QGIS Hub projects

These packages are the four community projects shown in the **QGIS Hub** tab of the
Showcase view. They are the real QGIS Hub downloads, bundled locally so the page can
open them without a CORS proxy or a network round trip to hub.qgis.org:

| id | QGIS Hub page | creator | original upload |
|---|---|---|---|
| `charts` | https://hub.qgis.org/geopackages/16/ | Klas Karlsson | 2023-09-10 |
| `wildfires` | https://hub.qgis.org/geopackages/26/ | Denney | 2025-05-28 |
| `northern-lights` | https://hub.qgis.org/geopackages/22/ | Lindie Strijdom | 2025-04-03 |
| `portugal` | https://hub.qgis.org/geopackages/6/ | Tim Sutton | 2020-12-16 |

QGIS Hub content is licensed under
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Keep the attribution
and the share-alike terms when reusing these files. The project files also credit their
data sources, e.g. CalFire for the wildfire perimeters and CARTO for the Dark Matter
basemap in the time-series demo.

## What was done to make them run here

A QGIS Hub project download is a GeoPackage with the project stored in the
`qgis_projects` table. The page's `project_open` tool opens `.qgs`/`.qgz` files, not a
project embedded in a GeoPackage. So, for each project:

1. The project blob is read from `qgis_projects` and unpacked to `project.qgz`.
2. Its `<qgis projectname="…">` and first `<title>` are set to the display title; no
   layer, style or layout data is changed.
3. The original GeoPackage keeps its original file name because the project's layer
   sources use relative `./<name>.gpkg|layername=…` paths.
4. `project.qgz` and the GeoPackage live in one folder. On `Open in QGIS` the page
   downloads both into `/home/web_user/qgis-hub/<id>/` with the existing page
   `download` tool, then calls `project_open` and (for the wildfires demo) the native
   QGIS action `mActionTemporalController`.

The page-layer manifest is `hub.json`: title, creator, source page, summary, tags,
thumbnail, files, and the optional native action to trigger after opening. The
`?hub=<id>` URL opens a project directly and can be copied from each card.

The source projects were saved by older QGIS releases (3.17–3.40); QGIS 4.2 opens them
with the usual older-project warning, and labels that use fonts not in this build (e.g.
Tahoma, Cataneo BT) fall back to an available font.

## Adding another featured project

Download the Hub GeoPackage, extract the `.qgz` as above, keep the GeoPackage's file name,
put both plus a square thumbnail under `demo/hub/<id>/`, and add an entry with its asset
list to `hub.json`. Nothing here changes QGIS itself.
