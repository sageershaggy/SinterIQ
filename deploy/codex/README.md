# Codex audit readers

Rebuild the image from the repository root after updating the shared bridge in
`services/agy-bridge`. Recreate the main Codex container and any extra Codex
workers with that image, preserving each account's existing home volume.

The new bridge advertises `auditReaders: true` on authenticated health checks.
Older images stay available for ordinary work but cannot take audit leases.
`audit_codex` uses the `dna` entry in `CODEX_TASK_MODELS`, then `CODEX_MODEL`,
then the CLI default. All Codex workers count as one model for blind readings.
Keep at least one agy or Claude worker selected for the other reading.
