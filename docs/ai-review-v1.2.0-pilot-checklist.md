# v1.2.0 Real AI Review Pilot Checklist

## Before starting

1. Create or edit the root `.env` file. Do not commit it.
2. Set `AI_PROVIDER=openai`.
3. Set `OPENAI_API_KEY` to an API key from the OpenAI Platform project that has billing enabled.
4. Set `OPENAI_MODEL=gpt-6-luna` (or leave it empty to use the same default).
5. Keep `AI_REVIEW_PILOT_LIMIT=10`, `AI_REVIEW_MAX_FRAMES=5`, and `AI_REVIEW_QUEUE_CONCURRENCY=1` for the first test.
6. Restart the API so it reloads `.env`.
7. Confirm the AI Review configuration panel shows `gpt-6-luna`, not `SIMULATED`.

## Run the pilot

1. Open the audit with the matching GPS date and LEN ID.
2. Wait until video processing and Computer Vision have completed.
3. Open AI Review and choose **Jalankan Pilot 10 Video**.
4. Wait for the 10 jobs to finish. The panel records API-reported input/output tokens and estimated cost.
5. Download `video-validation.json` and compare the 10 results against manual inspection.
6. Pay special attention to the poster's physical placement. Vehicle stickers/livery must not count as shop-mounted promotional material.
7. If the pilot quality is acceptable, choose **Lanjutkan Semua Sisa Video**. Otherwise, keep the pilot results and revise the reviewer/prompt before processing the rest.

## Acceptance criteria

- `reviewer.provider` is `openai`.
- `reviewer.model` is `gpt-6-luna`.
- `reviewer.simulated` is `false`.
- Each completed video has poster, human, and shop findings, concise reasons, and only valid evidence-frame IDs.
- A poster PASS requires an official reference match, `STORE_FIXTURE` placement, and at least one evidence frame.
- A human PASS requires at least one person and at least one evidence frame.
- A shop PASS requires a retail-environment observation and at least one evidence frame.
- Token counts and estimated USD cost are present when the model is `gpt-6-luna` and API usage is returned.
- No Final Audit is run as a complete batch while eligible videos remain `NOT_REQUESTED`.

## Important

- Mock remains the default. It never calls OpenAI and must not be treated as a visual review.
- A Mock run with matching GPS/video scope is excluded from the operational Review Queue. GPS and short-visit findings remain independent; source-scope mismatch remains a blocker.
- The application sends selected still frames and three official poster reference images. It does not send the original MP4, exact GPS coordinates, customer identity, LEN ID, or recording timestamp in the AI prompt. Still frames may visibly contain people and shop environments.
- API usage/cost displayed by the app is an estimate based on response usage and published standard token prices. It is not the final billing invoice.
