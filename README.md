# Histograph

Explore Wikipedia biographies by birth year, occupation, geography, and other groupings.

![Histograph screenshot](data/histograph_screenshot.png)

## Run locally

Install Node.js 20.19+ and Python 3.11+. On Windows, the launcher uses `py`.

```sh
npm install
npm run prepare-data
npm run dev
```

Open [the development server](http://127.0.0.1:5173/). Data preparation downloads the source archive if needed and creates the local data files. To serve a production build, run `npm run build` followed by `npm start`, then open [the production preview](http://127.0.0.1:4173/).

## Project layout

| Path | Role |
| --- | --- |
| `src/main.tsx`, `src/LegendMenus.tsx`, `src/styles.css` | React interface, filters, legend, and themes |
| `src/Points.tsx`, `src/histogram.ts`, `src/MapView.tsx` | Timeline, histograms, and map rendering |
| `src/*.worker.ts` | Timeline aggregation and trajectory selection off the main thread |
| `scripts/prepare.py`, `scripts/serve.py`, `scripts/launch.mjs` | Data preparation, local HTTP and biography API, and launcher |
| `data/`, `dist/` | Generated dataset files and production frontend |

## Data

Biographies come from Laouenan et al. (2022), Sciences Po Dataverse v2.2, CC BY-SA 4.0. Birth years may be estimated. Country and polity groupings use the source's citizenship and era fields. Timeline markers use approximate European chronology. Map coordinates come from the dataset, and country outlines come from Natural Earth via World Atlas. [Dataset](https://doi.org/10.21410/7E4/RDAG3O) · [Research paper](https://pmc.ncbi.nlm.nih.gov/articles/PMC9184645/)
