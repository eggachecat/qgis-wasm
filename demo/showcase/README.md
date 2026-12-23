# Showcase sample data

These files are used by the workspace **Showcase** view (`web/shell/showcase.js`). They are demo data only; QGIS itself
is unchanged.

## `mont_blanc_dem.asc` + `mont_blanc_dem.prj`

A 600 × 600 elevation grid (ASCII grid, WGS 84 / OGC:CRS84) for the Mont Blanc massif:
longitude 6.4–6.9 E, latitude 45.5–46.0 N, 30 m source data averaged to 3 × 3 source cells (≈78 m × 92 m).

Source: SRTM 1 arc-second (NASA/USGS), distributed by the AWS Open Data **Terrain Tiles** program
(`https://s3.amazonaws.com/elevation-tiles-prod/skadi/N45/N45E006.hgt.gz`), subset and resampled here.
SRTM data are in the public domain.

## `europe_cities.geojson`

Population centres in Europe with `pop_max` ≥ 100,000, extracted from **Natural Earth 1:10m Populated Places (Simple)**
(`ne_10m_populated_places_simple.geojson`), fields kept: `name`, `pop_max`, `adm0name`, `iso_a2`. Natural Earth data are
in the public domain.

## Live OpenStreetMap

The "15-minute service area" case loads roads live through the deployment's `osm` query source (Overpass). OpenStreetMap
data © OpenStreetMap contributors, ODbL 1.0.
