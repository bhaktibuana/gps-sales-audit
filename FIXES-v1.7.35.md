# GPS Audit v1.7.35 – DEV fixes

## Evidence preview authentication
- Evidence thumbnails and the enlarged preview now fetch image bytes through the application's authenticated `fetch` pipeline, allowing the existing Bearer-token wrapper to authorize evidence requests.
- Images are rendered from Blob URLs and revoked when the component unmounts or the source URL changes.

## Login transition / initial audit-history request
- Initial audit-history loading is now gated on `authReady` and an authenticated `authUser`, preventing protected audit-history requests from firing during session initialization and producing a transient unauthorized warning.

No API routes, authorization rules, or audit business rules were changed.
