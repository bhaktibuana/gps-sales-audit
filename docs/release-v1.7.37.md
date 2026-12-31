# GPS Sales Audit v1.7.37 — AI Model Laboratory

## Changes
- Added model selection for AI Evidence Review: GPT-6 Luna, GPT-6.1 Terra, GPT-6.2 Sol, and GPT-6.3 Astra.
- Model selection is submitted with the AI Review run and copied into each queued job, so queue execution does not depend on a later environment-variable change.
- Persisted reviewer model identity remains attached to each per-video result; existing result aggregation reports the actual stored model.
- Added a model pricing catalog so token usage can be estimated for the selected model.
- Added a model selector to the AI Review panel.

## Compatibility and cautions
- Existing `OPENAI_MODEL` remains the default when no model is selected.
- Mock mode remains unchanged and does not make external API calls.
- The model identifiers and per-token rates in the catalog must match model IDs and current pricing enabled for the configured API project. If an identifier is unavailable to that project, the provider will reject the request; no fallback model is silently substituted.
- Pricing estimates use provider-reported input/output token counts and do not include taxes, cached-token pricing, or other possible charges.

## Baseline
Built on the user-designated `gps-sales-audit-v1.7.36.zip` baseline.
