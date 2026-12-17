# Histograph

Explore Wikipedia biographies by birth year, occupation, geography, and other groupings.

## Publish on GitHub Pages

The complete site is in `docs/`. Push that folder including its subfolders, then choose **Settings → Pages → Deploy from a branch → main → /docs → Save**. Use your publishing branch if it differs. For an upload to the repository root, upload the contents of the folder and choose **/(root)**. Keep index.html, assets and dataset together. The browser resolves paths relative to the site, so a repository subpath works. See [GitHub's publishing instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

The build uses ordinary static HTTP hosting. Search, person details, both Atlas projections, link lookup and maps run entirely in the browser. Opening an external Wikipedia link requires internet access. The opening timeline requests only the date index, labels and continent codes. Other data loads on demand. Use a modern browser with WebGL 2 and DecompressionStream.

## Run locally

Serve the ready-built folder with any static server. For example, run `py -3.11 -m http.server 4173 --bind 127.0.0.1 --directory docs` and open [the site](http://127.0.0.1:4173/). Opening index.html directly from the file system will not load workers and data reliably.

For development, install Node.js 20.19+ and run `npm ci` followed by `npm run dev`. Run `npm run build` to regenerate docs and `npm start` to preview it. Development and builds reuse the published dataset on a fresh checkout. The local staging folder is `.site-data/`.

Only when regenerating the underlying dataset, run `npm run prepare-data` with Python 3.11+, then the graph and Atlas steps below. Run `npm run prepare-site` to repack the data, then `npm run build`. The data preparation pipeline is independent of hosting.

## Atlas

Open [Atlas](http://127.0.0.1:4173/#atlas) on the production server. Scroll to zoom around the pointer, drag to pan, or search by name. Hover for a person's birth year, citizenship, role and total incoming plus outgoing links. Click for the biography panel. The date slider, legend, Isolate and Exclude work on fixed positions. Contours show relative density within the current view. Labels describe common roles and countries in visible areas and may change with zoom.

After [extracting English links](scripts/LINKS.md), build the Atlas files with Python 3.11 and the same prepared dataset.

```powershell
.\.venv-graph\Scripts\python.exe -m pip install -r scripts/requirements-atlas.txt
.\.venv-graph\Scripts\python.exe scripts/embed.py
.\.venv-graph\Scripts\python.exe scripts/project.py
.\.venv-graph\Scripts\python.exe scripts/atlas_labels.py
.\.venv-graph\Scripts\python.exe scripts/neighbors.py
.\.venv-graph\Scripts\python.exe scripts/graph_only.py
```

The December 2026 graph directory contains `embedding.npy` (64 float32 features) and `projection.npy` (two coordinates), both indexed by person_id minus one. The encoder uses seeded random feature vectors for citizenship, region, occupation and role plus a smooth encoding of birth year. Two rounds of degree-weighted neighbor aggregation include a random identity vector to capture shared neighbors. Outgoing links have weight 1 and incoming links 0.7 before normalization. The 956,022 people with no retained links use metadata alone.

The map fits t-SNE to 16,000 landmarks and interpolates from up to eight nearby landmarks with small seeded jitter to separate overlaps. Local proximity suggests similar features or links. Distances between distant clusters have little interpretive value. Shared templates can dominate a neighborhood, and the encoded metadata itself encourages clustering by country, time and occupation.

Use **Hybrid · linked** and **Graph only** to compare the same 1,335,795 people. Hybrid · linked preserves the original Hybrid coordinates and hides people without edges. Graph only computes a separate layout from English Wikipedia hyperlinks. The colors, search results, filters and labels still use biography data. The axes of the two projections are independent. Compare nearby people and cluster membership, not absolute coordinates. Select someone and zoom in to keep them centered when switching.

Selecting a person highlights their English Wikipedia neighbors within the active filters. Orange means the selected article links out, blue means another article links in, and purple means both. Counts refer to distinct people. Use Reset atlas to see distant neighbors, and Escape, × or a blank click to clear. Links include templates and references.

See the [Atlas audit](scripts/ATLAS.md) for feature sensitivity, runtime file sizes and static hosting requirements.

## Project layout

| Path | Role |
| --- | --- |
| `src/main.tsx`, `src/LegendMenus.tsx`, `src/styles.css` | React interface, filters, legend, and themes |
| `src/Points.tsx`, `src/histogram.ts`, `src/MapView.tsx` | Timeline, histograms, and map rendering |
| `src/*.worker.ts` | Timeline aggregation, trajectory selection and name search |
| `scripts/prepare.py`, `scripts/static_data.py`, `src/staticData.ts` | Source preparation, static export and browser lookup |
| `data/`, `docs/` | Offline preparation files and publishable site, respectively |

## Data

English person-to-person hyperlinks are extracted separately from pinned Wikimedia SQL dumps. See [the extraction guide](scripts/LINKS.md) for setup, commands, outputs, coverage definitions, and validation. This pipeline uses the complete local person list and preserves the IDs used by the visualization.

Biographies come from Laouenan et al. (2022), Sciences Po Dataverse v2.2, CC BY-SA 4.0. Birth years may be estimated. Country and polity groupings use the source's citizenship and era fields. Timeline markers use approximate European chronology. Map coordinates come from the dataset, and country outlines come from Natural Earth via World Atlas. [Dataset](https://doi.org/10.21410/7E4/RDAG3O) · [Research paper](https://pmc.ncbi.nlm.nih.gov/articles/PMC9184645/)
