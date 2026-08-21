# CSV table

A table over one delimited file, with a filter box and click-to-sort headers.

**Reach for this when** the project has tabular text — CSV, TSV, anything
delimited — and the user wants to look at it, sort it, or find a row.

**Do not reach for this when** the question is about shape rather than rows: a
distribution, a trend, a comparison. Those want a chart, and a table of 500 rows
answers none of them.

## What it needs

Nothing installed. It reads the file with `usePanelFile`, so the file stays the
source of truth and the panel costs nothing to generate regardless of size.

## Adapting it

- **Point `FILE` at the real file.** That constant is the only thing that must
  change for it to work at all.
- **Set the delimiter.** It sniffs comma vs tab vs semicolon from the header,
  which is right often enough to keep, but check against the actual file.
- **Fill in `sort_by`'s options** with the real column names. The template ships
  an empty list because it cannot know them; an empty select renders as a dead
  control.
- **Drop the filter** if the data is small. It earns its space at hundreds of
  rows, not at twenty.

Numeric columns are detected by sampling values, so numbers sort as numbers
rather than as strings. If a column is numeric but stored oddly (currency,
thousands separators), parse it in `toNumber` rather than working around it in
the comparator.
