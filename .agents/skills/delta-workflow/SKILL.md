---
name: delta-workflow
description: Coordinate authorized Delta changes through a planner, a sole implementer, and independent review, with evidence-based fixes and release handoff.
---

# Delta workflow

Use the planner, implementer, and reviewer workflow by default for Delta implementation tasks under the user's standing instruction, subject to higher-priority instructions. Keep the approved task scope and release authorization explicit throughout the task.

## Read decisions before planning

For ERP or Drive changes, the coordinator reads the [ERP decision record](../../../docs/erp-decisions.md) and [dashboard UX standard](../../../docs/dashboard-ux.md) before dispatch. Include their paths and applicable decision IDs in the handoff. Each role reads the referenced record and standard before making decisions in its role.

- The planner names the shipped behavior to preserve and any authorized decision to change. Flag conflicts and missing evidence in the plan before implementation.
- The implementer checks the agreed criteria, cites decision IDs with the results and flags any behavior that conflicts with the plan.
- The reviewer checks the actual diff against those IDs and the affected regression cases. Resolve conflicts through planner arbitration or user authorization as applicable.
- Record an approved product decision or supersession immediately, even if implementation follows later. Update the record with verification when the change ships. Link the updated IDs in the review and release handoff. Leave unapproved proposals open.

## Dispatch

The coordinator is the only agent that dispatches work, including fixes and follow-up reviews. Role agents report to the coordinator and do not delegate.

| Role | Model | Reasoning effort | Access |
| --- | --- | --- | --- |
| [Planner](references/planner.md) | `gpt-6.3-astra` | `medium` | Read-only |
| [Implementer](references/implementer.md) | `gpt-6.2-sol` | `low` | Sole writer for the change |
| [Reviewer](references/reviewer.md) | `gpt-6.2-sol` | `medium` | Independent and read-only |

Set `model`, `reasoning_effort`, and `fork_turns: "none"` explicitly in each spawn. Since the role starts without conversation history, give it a self-contained message with the repository and baseline, user objective and authorization, relevant constraints, role instructions or their path, expected output, and any evidence it needs. On follow-up, provide the current diff or revision and the decision or evidence that prompted it. If a requested model is unavailable, report that to the user before any substitution.

## Plan, implement, and review

1. Have the planner inspect the baseline and return the scope, acceptance criteria, and checks. The coordinator gives the implementer the plan and approved write scope.
2. Have the implementer make the change, run the agreed checks, and return the changed paths, diff or revision, and evidence. Keep one writer active at a time.
3. Have the reviewer independently examine that version against the user request and acceptance criteria. Give the reviewer the plan and implementation evidence and require verification against the actual diff.
4. Send actionable findings to the implementer. After fixes, send the updated diff and check results back to the reviewer for re-review. If the implementer and reviewer disagree on a finding or acceptance criterion, route it immediately to the planner for a binding determination within the existing scope. Provide both positions and their evidence.
5. If the same issue persists after two rounds of fixes and re-review, send it to the planner with the latest evidence. The planner determines whether a narrower fix, stronger evidence, or a user decision is needed. Escalate to the user only when the planner cannot resolve the issue within the approved scope or the work requires scope expansion or a user decision. Include the blocker, evidence, and decision needed.

Match checks to the risk and affected user flow. Exercise realistic input or state transitions through normal entry points when behavior changes. Run appropriate scoped checks for documentation, and report any acceptance criterion the available checks could not verify.

After review clears, the coordinator verifies the final diff and check results and handles the release handoff. Follow the root `AGENTS.md` deployment instructions when the user authorizes production. For local-only work, report the local result and verification. Commit, push, publish, or deploy only within the user's authorization.

## User-visible dashboard changes

Apply the [dashboard UX standard](../../../docs/dashboard-ux.md) during planning, implementation, and review.

- The planner identifies the affected display states and acceptance criteria.
- The implementer supplies a focused before-and-after capture or a browser check that exercises the affected states.
- The reviewer compares Everyday and Pace against the criteria and the standard.
- When a change intentionally revises the standard, update the documentation and affected reference captures in the same change.
