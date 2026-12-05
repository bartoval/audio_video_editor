# ADR 023 — Agent proposals

## Status

Proposed (2026-12-04). Extends ADR 009 (agent bridge); uses ADR 015 (previews), ADR 017 (Before/After), ADR 019 (takes) and ADR 020 (traces).

## Context

With "Allow agent" on, the agent's commands run at once (ADR 009). In a professional tool a change the user has not heard should not land in the project: the user hears it, then decides.

## Decision

### 1. The agent proposes; the user accepts

- A proposal is a list of commands with a plain description of each ("De-esser on Vocals, 6.5 kHz, only 1:42–2:05").
- It plays as a preview, an override on the mix (ADR 015), so **Before/After** compares it loudness-matched (ADR 017).
- **Accept** runs it as one transaction: one undo step. **Reject** changes nothing. **Edit** puts it in the Inspector as a draft, finished by hand and applied with Apply changes.
- Audio the AI makes arrives as takes (ADR 019).
- **Apply directly** (Advanced) lets the agent's commands run at once, as today.

### 2. The Assistant sidebar

The Assistant is a sidebar of its own on the right, apart from the side panel (Library over Inspector, 2026-12-05). It takes requests and lists proposals; clicking a command selects what it touches. Proposals from an external agent (MCP) appear there too: the bridge proposes instead of executing unless Apply directly is on.

### 3. Every agent change is visible

What an accepted proposal changed is traced once (ADR 020), and the undo history marks the step as the agent's.

## Consequences

- The bridge gains a proposal call next to the command calls; the tab answers once the user accepts, rejects or edits (or after a time-out, as a rejection the agent can read).
- The command layer gains a dry run that turns a list of commands into preview overrides without touching the project.

## Alternatives considered

- **Run at once, with undo:** the user finds out what changed only by listening afterwards, and an unnoticed change stays.
- **A confirmation per command:** too many questions for a change made of several commands.
