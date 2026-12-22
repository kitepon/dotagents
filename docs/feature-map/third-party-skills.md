# Pinned third-party skills (design)

[Overall index](../09_feature-map.md) / [setup](setup.md) / [Jev runbook](../../shared/runbooks/jev-computer-use.md)

Protects the global skill directories of every host from upstream skill supply-chain compromise (skills.sh campaign, 2026-12) and from repository-slug takeover. Third-party skills are deployed only as audited bytes. `agents-update` does not run the `skills` CLI.

## Function diagram

```mermaid
flowchart LR
  U[agents-update] --> T[typesafe-setup]
  U --> J[jev-setup, agent-desktop, macOS]
  T -->|installPinnedSkill typesafe-ai| P[pinned-skill]
  J -->|installPinnedSkill agent-desktop| P
  P -->|read pin| PT[(PINS table in repo)]
  P -->|GET raw.githubusercontent.com/repo/commit/path| G[GitHub]
  P -->|write verified bytes| H[(skill directories in HOME)]
```

## Contracted port

| Item | Contract |
| --- | --- |
| Entry | `lib/factory/pinned-skill.mjs: installPinnedSkill(name, roots)` |
| Pin (owned by this module) | `repository`, 40-hex `commit`, `path`, and the complete file list with the SHA-256 of each file |
| Input | pin name and the target skill roots; no floating ref, no version range |
| Output | each `<root>/<name>/` holds exactly the pinned files, no other entry |
| State owner | only `<root>/<name>` for pinned names; other skills are never touched |
| Targets | typesafe-ai: `~/.agents/skills` (Codex and Cursor read it; the same layout the `skills` CLI produced), `~/.claude/skills`, `~/.grok/skills`. agent-desktop: `~/.agents/skills` |
| Unexpected payload | only listed files are ever requested or written, so added scripts or `node_modules` upstream cannot reach HOME; an existing directory with extra entries is rebuilt |
| Write order | all files are downloaded and verified first; each target is then built in `.<name>.pin-tmp` and swapped in |
| Failure | `SKILL_PIN_FETCH_FAILED` (download) or `SKILL_PIN_HASH_MISMATCH` (bytes differ from the pin), with the skill name and `repository@commit/path/file`; nothing is written; the step fails and later update steps continue |
| Recovery | fetch failure: the next run retries. Hash mismatch: review the upstream commit and change the pin in a PR |

## State transitions (per pinned skill, per run)

| State of targets | Event | Next state |
| --- | --- | --- |
| all equal to pin | run | unchanged, no network |
| missing, stale, extra entries, or a symlink | run, all files download and verify | each target replaced by the pinned files (equal to pin) |
| missing, stale, extra entries, or a symlink | download fails or hash differs | unchanged, named error |
| partially replaced (process killed) | next run | not equal to pin, so replaced again |

No persisted state other than the directories themselves; no lock, no prompt, no quarantine.

## Retired upstream pieces (agent-desktop, macOS)

Upstream removed the `jev-desktop` helper and skill (commit `6c62073e`, 2026-12-09), so desktop operation is the upstream `agent-desktop` skill and CLI without a Jev loop (agreed with the JEV coordinator).

| Item | Treatment by jev-setup |
| --- | --- |
| `~/.agents/skills/jev-desktop`, `~/.codex/skills/jev-desktop` | removed (installed by this factory, no longer published). Absent stays absent |
| `~/.codex/skills/agent-desktop` | removed only after the pinned copy in `~/.agents/skills` is in place (no duplicate, unpinned copy) |
| `~/Developer/agent-desktop` | no longer cloned or pulled. Existing directories are never deleted (JEV's version collector still reads them) |
| `~/.config/dotagents/agent-desktop-fork.json` | unchanged: the pinned-revision CLI install still honours it |

## Changing a pin

Read every file of the skill directory at the new commit, then update `commit`, the file list and the hashes in one PR. A new script or `node_modules` entry is a review finding, not something to list.
