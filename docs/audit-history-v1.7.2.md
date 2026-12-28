# Audit History Pagination Scroll — v1.7.2

## Behavior
- Clicking Previous or Next changes the current server-paginated result page.
- After the page state changes, the `.main-scroll` content container scrolls smoothly to `top: 0`.
- The scroll is triggered only by explicit pagination navigation.
- Search, filter, sort, and page-size changes do not trigger the pagination scroll behavior.

## Implementation
- `historyPaginationScrollRef` marks explicit pagination navigation.
- `navigateHistoryPage()` sets the marker and updates the page number.
- An effect observing `historyPage` consumes the marker and calls `scrollTo({ top: 0, behavior: "smooth" })` on the main scroll container on the next animation frame.

## Regression checks
1. Scroll to the bottom of Audit History and click Next: content smoothly returns to the top.
2. Scroll to the bottom and click Previous: content smoothly returns to the top.
3. Change search, filters, sorting, or page size: do not trigger this pagination-specific scroll.
4. Verify data pagination and existing audit row actions remain unchanged.
