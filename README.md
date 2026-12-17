# Histograph

An interactive visualization of over 2 million Wikipedia biographies to explore historical figures across time, geography, occupations, and relationships.

## Features

- **Timeline:** Explore historical figures by birth year, occupation, citizenship, and region.
- **Map:** Explore the geographical distribution of historical figures.
- **Atlas:** Explore relationships between people through two-dimensional projections based on biographical attributes and Wikipedia hyperlinks.
- **Search and filtering:** Find individuals, inspect their biographies and connections, and compare groups of people.

## Run locally

```bash
npm ci
npm run dev
```

Requires Node.js 20.19+.

To build and preview the production site:

```bash
npm run build
npm start
```

## Deployment

Histograph is a static web application built with React and TypeScript. All visualization, search, and filtering run in the browser.

The production site is available in `docs/` and can be hosted directly on GitHub Pages.

## Data

Biographical data comes from [Laouenan et al. (2022)](https://pmc.ncbi.nlm.nih.gov/articles/PMC9184645/), *A cross-verified database of notable people, 3500 BC–2018 AD*.

- [Biographical dataset](https://doi.org/10.21410/7E4/RDAG3O) — CC BY-SA 4.0
- [Wikimedia dumps](https://dumps.wikimedia.org/) — links between Wikipedia articles
- [Natural Earth](https://www.naturalearthdata.com/) — geographical boundaries

The dataset reflects Wikipedia's coverage and biases and should not be interpreted as a representative record of historical populations.

## Technical documentation

- [Wikipedia link extraction](scripts/LINKS.md)
- [Atlas construction and evaluation](scripts/ATLAS.md)
