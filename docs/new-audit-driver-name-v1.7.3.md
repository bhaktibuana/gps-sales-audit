# New Audit — v1.7.3

## Changes
- Added optional `Nama Sopir` field to the Persiapan Data identity form.
- Kept Nama Sales, LEN, Kendaraan, and Nama Sopir in one row on desktop layouts.
- Added responsive two-column and single-column layouts for narrower screens.
- Persisted `driverName` in PostgreSQL and exposed it through the audit API. Existing records remain compatible and show an empty value.
- Restored the driver name when reopening an audit and included it in the Final Audit identity/report metadata.
- Standardized capitalization for the New Audit preparation labels and headings.

## Validation
- Static source checks completed. Full dependency-backed build was not run in this environment.
