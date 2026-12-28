# GPS Sales Audit v1.7.33

## Changes
- Added an interactive Audit Map modal from the bottom of Audit Results, before the Investigasi Temuan action. The modal reuses the existing MapViewer and includes a shortcut to the full Map Viewer page.
- Added a mandatory login screen backed by the existing `/api/auth/login` and `/api/auth/me` session flow. The app checks the server session on startup and keeps the existing tab token for refresh continuity.
- Protected API routes by default with the existing session guard. Only login and health endpoints are public. The login endpoint also issues an HttpOnly session cookie so native video playback requests can authenticate without custom headers.
- Consolidated the signed-in user's identity and Logout action into a profile dropdown at the right side of the top navigation.

## Notes
- Initial administrator credentials remain configured through `INITIAL_ADMIN_USERNAME`, `INITIAL_ADMIN_PASSWORD`, and `INITIAL_ADMIN_NAME` in `.env`.
- Session duration remains controlled by `AUTH_SESSION_HOURS`.
- No database schema or audit business-rule changes are included.
