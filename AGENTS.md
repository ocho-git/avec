# Avec

Read [CLAUDE.md](CLAUDE.md) for the shared project instructions, decisions and testbed boundaries. They apply to Codex too. Then read [docs/HANDOFF.md](docs/HANDOFF.md) and the relevant build note.

The Claude/Codex integration is described in [docs/build/C1-codex.md](docs/build/C1-codex.md). Codex uses the pinned runtime in `@avec/daemon`; regenerate the adapter's types with `node packages/daemon/scripts/codex-types.mjs` when upgrading it.
