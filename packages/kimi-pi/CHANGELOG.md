# Changelog

## [Unreleased]

### Fixed

- Update schema typing and system-message tests for Pi 1.5.0.
- Do not automatically restart cancelled or failed responses after a budget warning.
- Check final usage for warning thresholds when streaming usage was unavailable.
- Replace the unconditional reasoning-preservation claim with the actual session-level guarantee.

### Added

- Regression coverage for streamed reasoning, warning timing, and error/cancellation handling.
- Document the serving-layer requirements for warnings before reasoning exhausts output.
