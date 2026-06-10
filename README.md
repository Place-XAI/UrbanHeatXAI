# UrbanHeatXAI — LCMI Global Urban Heat Explorer

Interactive explorer for the global LCMI (Local Conditional Mutual Information)
urban heat sensitivity atlas: **260 cities · 6 epochs (2000–2025) · day & night**.

**Live site:** https://place-xai.github.io/UrbanHeatXAI/v1/

## Views

- **Map** — world selection map; color cities by driver sensitivity (mean |β|,
  signed β), its 2000→2025 trend, model fit R², or pixel count; click a city to
  open its dashboard.
- **City** — model fit, driver ranking, all-driver |β| trajectories; raw MODIS
  LST day/night maps (6 epochs, native ~1 km grid); per-variable blocks with raw
  band maps, LCMI β surfaces (gray = study area), LOWESS response curves and
  β-distribution ridge plots.
- **Compare** — one or two cities side by side with selectable indicators;
  unified color scales across the pair.
- **Groups** — distributions and mean trajectories grouped by development
  status, income group, continent, region, population tier, or country.

## Notes

- Fully static site; data is served as gzipped JSON and decompressed in the
  browser (requires a 2023+ browser with `DecompressionStream`).
- β values are in °C per standard deviation of the driver, estimated per pixel
  by weighted local regression within the LCMI framework.
- Data: MODIS MOD11A2 LST, GHSL (BUILT-S/V, POP), VIIRS DNB, SRTM, JRC Global
  Surface Water; city metadata from GHS-UCDB R2019A.

`v1/` is the first public version; future revisions will be added as `v2/`, …
