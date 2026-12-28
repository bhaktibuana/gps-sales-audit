# Release v1.7.35

## Navbar environment indicator
- The Development indicator (yellow dot and label) is shown only when `VITE_APP_ENV=development`.
- In Production, the indicator is not rendered at all, leaving the navbar clean.
- Unknown or unset values also do not render the indicator.

## Deployment
Set `VITE_APP_ENV=development` for DEV and `VITE_APP_ENV=production` for PROD before building the web image.
