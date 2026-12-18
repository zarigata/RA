# Shared-surface service identity

Runs launched from shared surfaces execute under a service
identity, never as whichever human pressed Run. Every steering
input is attributed to its human in the run record, and
personal-secret env is not loaded into shared-surface runs.

## Surfaces

- `board-remote` — the Board served on a non-loopback bind
  (token auth enforced). The daemon marks these runs shared
  automatically; a loopback Board is a local run and is unchanged.
- `chat-bridge` — programmatic launches that pass
  `sharedSurface: { surface: "chat-bridge", launchedBy }` to
  `runTaskAgent` / `runFullDevTask`.

The stamped identity is `svc:<surface>` (for example
`svc:board-remote`) and rides the run record
(`TaskResult.sharedSurface` / `RunResult.sharedSurface`, plus the
Board snapshot's `serviceIdentity`, `launchedBy`,
`personalSecretEnvRemoved`, and `steeringAttribution` fields).

## Personal-secret env

Before anything loads env for a shared-surface run, secret-named
variables (the same name family as hook env scrubbing: `*KEY*`,
`*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*AUTH*`, …) are dropped.
Only the dropped **names** are recorded — values never appear in
any record. A provider credential a remote run legitimately needs
must be declared as a service credential by name
(`serviceEnvNames`); undeclared personal keys fail closed, so a
remote run that relied on a personal key stops with a named
provider-auth error instead of silently spending it.

## Steering attribution

Steering notes carry their human (`sendSteer(key, text, from)`,
drained with attribution via `drainSteerNotes`). On a shared
surface every steering input must name a human: the legacy local
label `user`, empty names, and reserved names (`service`,
`system`, `svc:*`, …) are refused by name before the note reaches
the conversation, so nobody can impersonate the service identity.
Attribution is append-only and frozen — a later input cannot
overwrite or re-attribute an earlier one — and inputs beyond the
256-entry cap are counted in `steeringOverflow`, never dropped
silently. Conversation labels name the steerer:
`[steering from ana mid-run] …`.

Attribution records who the surface says steered; it is not
authentication. Per-steerer auth/billing on top of the surface's
own auth remains future work.
