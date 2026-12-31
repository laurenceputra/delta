# Before planning Delta changes

For work that touches ERP forecasts, tariffs, GPS recovery or the driving dashboard, read the applicable [ERP decisions](docs/erp-decisions.md) and [dashboard UX standard](docs/dashboard-ux.md) before choosing an approach. Follow the dashboard UX standard for user-visible dashboard changes. The coordinator includes the relevant decision IDs in each planner, implementer and reviewer handoff. Flag conflicts with shipped decisions before making changes. Treat proposed decisions as open work until the user authorizes the change.

# Deployment

When the user requests a production deployment, publish the validated release through Sites and make sure the same release commit is on GitHub `main` (`laurenceputra/delta`). A push to a review branch or the separate Sites source repository does not replace updating GitHub `main`.

Fetch GitHub `main` first and preserve any newer work. Use a normal, non-force push or the repository's required review workflow. Verify both the production deployment and the GitHub `main` revision before reporting completion. A preview or local-only request does not update `main`.

# Delta agent workflow

Use the [Delta workflow skill](.agents/skills/delta-workflow/SKILL.md) by default for Delta implementation tasks under the user's standing instruction, subject to higher-priority instructions. The coordinator follows the skill for dispatch, review, and release handoff within the approved scope.
