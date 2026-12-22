# ADR-0000 — Architecture Decision Record Template

**Status:** Template (not a decision)  
**Date:** —  
**Decision ID:** ADR-NNNN  
**Deciders:** — (names/roles of people who approved)  
**Reviewed by:** — (names/roles of reviewers)

---

## Context

<!--
Describe the architectural problem or question. Include:
- What system constraint or business requirement creates this decision point?
- What forces are in tension (cost, performance, maintainability, team skill)?
- What has been tried or considered before?
- Which open questions from docs/decisions/open-questions-register.md does
  this address (list QID and blocker IDs)?
-->

## Decision

<!--
State the decision concisely. Use the form:
"We will [do X] because [reason]."

Be precise. If a provisional recommendation from the decision register is being
elevated to approved status, say so explicitly and reference the DEC-NNN.
-->

## Status transition

<!--
If this ADR resolves or partially resolves a decision in the canonical
decision status register, list the changes:
  - DEC-NNN: Provisional → Accepted (because: ...)
  - B-NN blocker: Open → Closed (because: ...)
  - Q-NNN question: Open → Answered (answer: ...)
-->

## Alternatives considered

<!--
List alternatives and why they were not chosen. Be honest about trade-offs.
Include the option of doing nothing or deferring.
-->

| Alternative | Why not chosen |
| ----------- | -------------- |
| Option A    | …              |
| Option B    | …              |

## Validation gates required before production use

<!--
List any validation exercises (VG-NN from AGENTS.md §7) that must pass
before this decision is used in production code. If none, state "None."
-->

| Gate  | Description | Status        |
| ----- | ----------- | ------------- |
| VG-NN | …           | Open / Passed |

## Consequences

<!--
What becomes easier? What becomes harder?
What new risks or constraints does this introduce?
What must be updated in other documents (OpenAPI specs, schema design,
agent rules, security model)?
-->

### Positive

- …

### Negative / trade-offs

- …

### Required follow-up

- [ ] Update `docs/decisions/decision-status-register.md` if a DEC changes status.
- [ ] Update `docs/decisions/open-questions-register.md` if a question is answered.
- [ ] Update relevant OpenAPI spec if API contracts change.
- [ ] Add or update acceptance tests that verify the decision holds.

## Revisit trigger

<!--
Under what circumstances should this decision be re-evaluated?
(e.g. "If Supabase connection pooling cannot support >N concurrent tenants
under the reference workload", or "If the measured LCP exceeds the approved budget.")
-->

---

_Template version: Phase 0 foundation, 15 October 2026._  
_Immutability rule: ADR status may change (proposed → accepted → superseded), but the original context and reasoning
must be preserved. Never delete an accepted ADR; create a superseding one instead._
