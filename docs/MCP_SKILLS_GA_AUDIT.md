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

## Residuals

Closed 2026-12-20 (same-day loop slice): capability negotiation
(initialize-negotiated protocol/capability/extension keys captured on
all three transports, keys only; GA-revision server without the
extension gets one `server/discover`, declared-no-skills refuses by
name, legacy servers never probed — a silent unknown-method server
must not stall the list), `skills/list` cursor pagination (<=16
pages, 512-entry cap, cursor-loop + malformed cursor refused by
name, cross-page duplicates refused), supporting-file on-demand
fetch (`fetchMcpSkillFile`: manifest-bound + approval-gated, size +
SHA-256 verified, bytes only — never loaded into context here),
URI-keyed approval identity (legacy name pin does not satisfy a GA
URI identity; revoke by name drops the URI pin).

Closed 2026-12-20 (residuals-2 slice): client initializes protocol
2026-07-28 declaring the skills extension as a client capability on
all three transports, with exactly one legacy 2024-11-05 retry when a
strict pre-GA server answers initialize with a JSON-RPC error
(transport failures never retry); `resources/directory/read`
consumed (`listMcpSkillDirectory`, CLI `ra mcp skills <server> files
<skill>`) gated on the server declaring `resources.directoryRead`,
prefix-bound hostile-safe listing, no bytes loaded.

Still queued in ROADMAP:

- Per-file permission granularity beyond per-skill approval is part
  of the director-gated auto-surface decision.
