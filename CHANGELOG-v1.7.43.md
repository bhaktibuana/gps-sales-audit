# GPS Sales Audit v1.7.43

## FASE 2.1 — Evidence Selection Engine

- Increased the default AI Review evidence-frame limit from 5 to 8, matching the Video Worker evidence output limit.
- Raised the configurable AI_REVIEW_MAX_FRAMES upper bound to 8.
- Updated Docker Compose defaults, development/production env templates, README, and pilot checklist to use 8 frames.
- Preserved category-tagged CV evidence selection for poster candidates (including vehicle-surface candidates), human, shop, vehicle context, and temporal context.
- No changes to AI model selection/experiment tracking, AI decision prompt, or Final Audit Rule Engine.

## Validation

- Python syntax compilation for `apps/video-worker/app/computer_vision.py`: passed.
- JSON/package version consistency: checked.
- Full npm build: not completed in the authoring environment because `npm ci` did not finish within the available execution window; the subsequent build attempt was blocked by incomplete dependencies. Run the Docker build in the deployment environment before production rollout.
