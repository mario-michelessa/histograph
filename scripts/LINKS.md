# English biography links

Extracts directed English Wikipedia hyperlinks between **all people in `data/people.sqlite`**. It includes undated people and does not restrict the match to the source dataset's older English-edition flag. The existing interface is unchanged.

The completed 1 December 2026 release contains **41,519,759 unique directed edges**. All **2,291,817 dataset people** are retained. Of these, **1,571,848** match canonical English articles and **1,335,795** have at least one retained incoming or outgoing edge. Another **236,053** matched people are isolated within this graph, and **719,969** have no matching canonical page through their dataset QID. Full counts, input checksums, and validation results are in `data/links/enwiki-20261201/graph.json`.

## Run

Requires Python 3.11+, the .NET 7 SDK/targeting pack, and DuckDB. The C# helper streams the large SQL tables without loading them into a database or executing SQL from the downloads. Python handles verified downloads and DuckDB exports.

PowerShell, from the project root:

```powershell
py -3.11 -m venv .venv-graph
.\.venv-graph\Scripts\python.exe -m pip install -r scripts/requirements-graph.txt
.\.venv-graph\Scripts\python.exe -u scripts/extract_links.py --snapshot 20261201
```

The 1 December 2026 inputs total about 11.8 GB compressed. Allow at least 40 GB of free disk for downloads, temporary range files, intermediate edges, the working database, and exports. Actual output size depends on the snapshot. DuckDB uses a 4 GB memory limit and four threads. The streaming helper also holds title dictionaries or dense integer lookup arrays in memory, depending on the stage.

Downloads use at most three simultaneous range requests and verify the complete file's SHA1 and size against the pinned dump manifest. Rerun the same command after an interruption. Complete transfers and extraction stages have checkpoints. Partial or unverified inputs never enter extraction. Use a new output directory if the source people database changes. Keep one extraction process per output directory.

Options:

- `--output PATH` chooses the output directory.
- `--people PATH` chooses a compatible prepared people database.
- `--download-only` fetches and verifies the five inputs.
- `--extract-only` processes downloaded files, waiting for a separate downloader if needed.
- `--sequential-downloads` uses one transfer per file, with up to three files downloading at once.
- `--connections 1` reduces concurrent transfers after server rate limiting (default 3, maximum 3).
- `--mirror https://dumps.wikimedia.your.org` uses a dump mirror when the primary server is congested. The original pinned manifest and checksums are still required. Incomplete ranges can resume from a mirror. Rate-limit responses back off for 30–60 seconds.

Normal runs print progress to the terminal. To keep a log, append `*> extraction.log` in PowerShell. A waiting `--extract-only` process does not detect a separate downloader's failure. Inspect that downloader's terminal/log if a required file never becomes ready.

## Outputs

Files live under `data/links/enwiki-20261201/` by default. `graph.json` with `status: complete` is the completion indicator.

| File | Contents |
| --- | --- |
| `nodes.parquet` | Every dataset person, existing metadata, English page ID/title where matched, coverage flag, and in/out degrees |
| `edges.parquet` | Unique directed pairs, source/target person IDs and QIDs, language, snapshot label |
| `graph.duckdb` | Queryable `nodes`, `edges`, `people`, and `pages` tables. Its `edges` table stores the two integer endpoints |
| `graph.json` | Coverage, counts, input checksums, extraction definition, validation results, and example links |
| `node-labels.json` | Occupation/geography category labels copied from the source database's adjacent `meta.json`, when available |
| `*.stats.json`, `*.done.json` | Stage statistics and resumable checkpoints |

`person_id` equals the row ID in the input `people.sqlite`, matching the IDs used by the timeline's `point-ids.bin.gz`. QIDs are the portable identifiers for joining other datasets. Occupation/geography columns retain the category indices from the input people database. Their labels are in `node-labels.json` and the original `data/meta.json`. The edge Parquet is sorted by its integer source and target IDs.

Example query:

```python
import duckdb
db = duckdb.connect('data/links/enwiki-20261201/graph.duckdb', read_only=True)
print(db.sql('''
    SELECT s.name AS source, t.name AS target
    FROM edges e
    JOIN nodes s ON s.person_id = e.source_person_id
    JOIN nodes t ON t.person_id = e.target_person_id
    WHERE s.qid = 'Q937'
    LIMIT 20
''').fetchall())
```

## Extraction definition

1. Join dataset QIDs to `page_props.wikibase_item`.
2. Retain canonical, non-redirect pages in namespace 0 using `page`.
3. Resolve local namespace-0 redirect chains, including aliases. Cycles and unresolved/external targets do not create edges.
4. Map `linktarget` IDs to the matching canonical people or their aliases.
5. Scan `pagelinks`, keeping links between two matched canonical people.
6. Remove self-links and deduplicate directed pairs, then calculate degrees and export.

The snapshot label identifies a Wikimedia dump release. The five tables are generated at different times, so the graph is not an atomic historical snapshot. The input biography metadata and English link snapshot also come from different dates.

These are **all internal article links, including links generated by templates**. Link location, mention frequency, and semantic relationship type are unavailable in these tables. An edge means the source page links to the target person's page. It does not identify a family relationship or establish influence.

A node with `has_enwiki_page=false` has no matching canonical page through its dataset QID in this snapshot. This can reflect an absent page, a Wikidata merge, a deleted page, or missing properties. It is distinct from a matched page with zero links to other dataset people. Wikidata item redirects/merges are not resolved in this version.

The helper validates the actual table column order and fails on unsupported schemas. Page and redirect scans validate ascending primary-key order before performing their streaming merge. The current dense linktarget index supports target IDs below 2,147,483,647 and fails explicitly above that bound.

## Verify

Build the helper, then run the end-to-end fixture:

```powershell
dotnet build scripts/link_extractor/LinkExtractor.csproj -c Release
.\.venv-graph\Scripts\python.exe scripts/test_extract_links.py
```

The fixture covers SQL quoting, Unicode, binary properties, compact and multiline inserts, redirect chains/cycles, external redirects, namespace filtering, undated/unmatched people, self-links, alias duplicates, and Parquet outputs. Every full export validates mapped endpoints, absence of self-links, and equality of edge counts and degree totals. Pair uniqueness is established by grouping the two endpoints.

Sources: [Wikimedia dump directory](https://dumps.wikimedia.org/enwiki/20261201/), [pagelinks schema](https://www.mediawiki.org/wiki/Manual:Pagelinks_table), [linktarget schema](https://www.mediawiki.org/wiki/Manual:Linktarget_table), [page properties](https://www.mediawiki.org/wiki/Manual:Page_props_table), [redirect schema](https://www.mediawiki.org/wiki/Manual:Redirect_table).
