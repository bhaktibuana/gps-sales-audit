# Acceptance checklist — v1.6.14

## Final Audit Report screen
- [ ] Report fits within the content area at desktop width without horizontal page overflow.
- [ ] Metadata and KPI cards align consistently and wrap at tablet/mobile widths.
- [ ] Long audit IDs, customer names, and reasons wrap inside their cells.
- [ ] Exactly one report action is shown: `Cetak / Simpan PDF`.
- [ ] Print action remains disabled until finalization requirements are met.

## PDF / print
- [ ] Browser print dialog opens from the single action.
- [ ] A4 portrait output hides sidebar, topbar, footer, and interactive controls.
- [ ] Report tables wrap within page width and do not create horizontal clipping.
- [ ] Long tables continue across pages; individual rows stay together where possible.
- [ ] Report header, summary cards, and conclusion remain readable in print preview.

## Indonesian date and time
- [ ] Audit date uses Indonesian long-date format.
- [ ] Tracking start/end and video timestamps use Indonesian date/time format.
- [ ] Time display uses Asia/Jakarta timezone and 24-hour clock.

## Regression
- [ ] Audit calculations, visit counts, invalid findings, stop-violation minutes, and penalty remain unchanged.
