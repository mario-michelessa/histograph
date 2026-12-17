# Atlas audit

The static build totals 241.7 MB across 90 files. A cold load of the default timeline under a repository subpath transferred about 0.89 MB with HTTP gzip for scripts, HTML and styles. The application decodes compressed .dat files directly. Initial size varies with browser, font coverage and host compression.

| Files under docs/dataset | Stored MB | Trigger |
| --- | ---: | --- |
| meta, continent | 0.62 | Initial timeline |
| Other grouping columns | 0.26–2.87 each | Selected grouping or filter |
| locations | 12.89 | First map visit |
| atlas, roles, role-labels and country | 25.95 | First Atlas visit, reuses country if cached |
| graph-only | 10.98 | First graph-only switch |
| names | 19.09 | First name query of two or more characters |
| bio/ | 53.17 | One block on person lookup |
| neighbors/ | 109.70 | One block on Atlas selection |

The downloaded data expands into typed arrays in memory. The app reconstructs years from timeline offsets and uses the timeline position as the lookup key. Browser memory also includes worker copies, search strings, WebGL buffers and canvas surfaces. Rendering uses WebGL 2 for Points and Map.

## Graph only

Run `scripts/graph_only.py` in the Atlas environment with the extracted graph and the matching point ID file. The encoder starts from seeded random unit vectors and uses only the two edge endpoints. The timeline ID array provides the row mapping for export. No biography features or Hybrid coordinates enter the model.

Each of 16 iterations aggregates outgoing neighbors with weight 1 and incoming neighbors with weight 0.7. Both endpoints receive a factor of (1 + degree) raised to −0.12. Each normalized aggregate incorporates the previous unit vector at weight 0.25 before renormalization. The final vector combines steps 2, 6, 10 and 16 with weights 0.15, 0.4, 0.8 and 1.0, then normalizes. The projection uses the same landmark t-SNE procedure as Hybrid, fitted independently. The different diffusion parameters mean this comparison also reflects the neighborhood size. Use the sensitivity experiment below to isolate individual inputs.

The files graph-only-ids.npy, graph-only-embedding.npy and graph-only-projection.npy share the same row order and are for analysis only. The browser loads graph-only.dat on first use. Zero-degree rows have placeholders and are excluded from rendering, counts and selection in both linked layouts.

## Distribution

Publish only the contents of docs or select that folder as the GitHub Pages source. All data paths are relative. Names, metadata and links require no application server. English biography URLs use the matching Wikipedia page ID. The fallback uses the recorded edition and Wikidata Special:GoToLinkedPage. Sitelinks may change after the snapshot.

Biographies and neighbor lists each use 28 packs with 40 independently compressed blocks per pack. A small offset table allows HTTP range requests. A server that ignores Range sends a whole pack of up to 2.2 MB for biographies or 4.85 MB for links. The client also supports this case. The graph database, SQLite file, original CSV, working vectors and SQL dumps are unnecessary for deployment.

Neighbor blocks use 2,048 consecutive timeline indices, a little-endian uint32 count per person and variable-length integers storing sorted neighbor index deltas with two direction bits. A median block is 95.6 KB, the largest 175.7 KB. The generator checks degrees against every graph node. Rebuild blocks and Atlas together after changing the graph or timeline order.

## Position sensitivity

Mean movement in pixels for a plot with a 1,000 px shorter side at reset zoom, rounded to the nearest pixel.

| Removed input | All | Linked | No links |
| --- | ---: | ---: | ---: |
| Broad occupation | 96 | 96 | 98 |
| Detailed role | 86 | 80 | 94 |
| Citizenship | 73 | 88 | 51 |
| Birth year | 33 | 40 | 22 |
| All links | 31 | 52 | 0 |
| Region | 14 | 17 | 9 |

The feature encoder uses fixed seeded random codes scaled by 1.00 for role, 0.85 for occupation, 0.78 for citizenship and 0.33 for region. Birth year uses cosine features with amplitude 1 and a time scale that widens for older births. The normalized metadata vector is combined with twice a random unit identity vector for propagation. Each step weights outgoing links by 1 and incoming links by 0.7, attenuates each endpoint by (1 + degree) raised to −0.35, then normalizes the result. The final normalized sum uses weights 1 for own metadata, 0.8 for the first step and 1.15 for the second. These are design choices. No labels or prediction loss were used to optimize them.

Run `scripts/sensitivity.py` in the Atlas environment after projection. The experiment samples 20,000 people, removes one feature across the whole dataset at a time, repeats propagation and maps the sample onto the original landmark vectors and positions. It uses the same random seeds and disables jitter in both layouts. The result in `data/links/enwiki-20261201/sensitivity.json` gives mean Euclidean displacement in Atlas units. One unit corresponds to 46% of the shorter plot dimension at reset zoom. This measures sensitivity to a missing input on the fixed map. Retraining the projection could change the whole layout. Correlated inputs, normalization and neighborhood changes mean effects cannot be added as shares of the final position.
