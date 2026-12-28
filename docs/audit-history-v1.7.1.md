# Audit History UX — v1.7.1

## Frontend
- Replace the load-more card list with a compact, horizontally scrollable data table.
- Search by audit ID, LEN, sales, vehicle, audit date, decision, and source filenames.
- Filter by workflow status, audit result, LEN, sales, and date range.
- Date presets: Today, Yesterday, Last 7 Days, Last 30 Days, and Custom Range.
- Sort by audit date, sales, LEN, workflow status, and audit result.
- Page sizes: 10, 25, 50, and 100 records.
- Show the current record range and total matching records, with Previous/Next navigation.
- Keep existing audit open behavior and status calculation.

## API
`GET /api/audits` now accepts `search`, `workflowStatus`, `decision`, `lenId`, `salesName`, `dateFrom`, `dateTo`, `sortBy`, `sortOrder`, `limit`, and `offset`.

Response shape:
- `items`: current page of audit records
- `total`: total records matching all active filters
- `limit`, `offset`: pagination metadata
- `facets.lens`, `facets.sales`: available filter values

Pagination, filtering, sorting, and total counting are performed by PostgreSQL rather than by loading all audits into the browser.
