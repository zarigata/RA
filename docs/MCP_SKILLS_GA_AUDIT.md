# MCP Skills GA parity audit (SEP-2640)

Audit 2026-12-20 (RA build loop, ROADMAP meta-watch item). Sources:
modelcontextprotocol.io Skills extension overview (SEP-2640 Final,
extension `io.modelcontextprotocol/skills`, protocol revision
2026-07-28+), C# SDK Skills docs. Auto-surfacing approved MCP skills
into agent context remains director-gated (separate ROADMAP item);
this audit covers discovery, fetch, verification, approval binding.

## Finding

RA spoke the pre-GA Beta shape only: `skills/get {name}` returning
inline content. A GA server returns metadata entries
`{uri, frontmatter, resources}` from `skills/list`/`skills/get`
(by URI), and serves bytes through base `resources/read`. RA would
have refused/misread every GA entry (no top-level `name`).

## Parity table

| GA requirement | Before | After this slice |
|---|---|---|
| Entry shape `{uri, frontmatter, resources}` | not parsed | parsed; name/description from frontmatter |
| Manifest: every file URI + SHA-256 + size, incl. SKILL.md | n/a | validated: ≤512 files, ≤16 MiB total, dup/bad digest/bad size refused by name |
| `resources: "dynamic"` (no manifest) | n/a | accepted, named dynamic; local content pin still applies |
| `skills/get` by URI refreshes stale entry | get by name only | get `{uri}` refresh; invalid refreshed entry refused |
| Bytes via `resources/read` | inline content only | text/blob, URI mismatch refused by name, 16 MiB cap |
| Host MUST verify size + SHA-256 before use | local pin only | manifest verify; mismatch = named refusal, no legacy downgrade |
| Host MUST compare frontmatter field-by-field | no | scalar fields compared; mismatch named |
| Persisted approval binds complete URI+digest set | content digest only | manifest-set digest pin; added/removed/changed file = `changed` |
| Identity `(server_origin, uri)` | server + skill name | server + config fingerprint + name; URI carried in entry (see residuals) |
| Lazy fetch (no whole-tree preload) | n/a | only SKILL.md fetched; supporting files bound by manifest, not fetched |
| Origin tagging (never indistinguishable from local) | CLI names server | unchanged; agent-context surfacing still director-gated |

Legacy Beta shape (`skills/get {name}` → inline content) stays
tolerant for older servers; a GA-listed skill never downgrades to
it on error.

## Residuals (queued in ROADMAP)

- Capability negotiation: GA servers declare `resources` +
  `io.modelcontextprotocol/skills` in `server/discover` on protocol
  2026-07-28+; RA still initializes `2024-11-05` with empty
  capabilities and calls `skills/list` unconditionally (tolerant
  failure). Discover/capability gating is a protocol-revision slice.
- Pagination: `skills/list` cursor not followed (512-entry local cap
  stands; truncated flag named).
- `resources/directory/read` (optional `directoryRead`) not consumed.
- Supporting-file fetch: manifest-bound but not yet loadable on
  demand; per-file permission granularity beyond per-skill approval
  is part of the director-gated auto-surface decision.
- Approval key still names skill name, not URI; a server renaming a
  URI under the same name re-pins via manifest digest change, but
  URI-keyed approvals are the cleaner GA identity.
