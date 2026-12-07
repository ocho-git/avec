# Releasing Avec

What the code does with the release key, exactly:

| | No release key yet (today) | Once the key is in `release-key.ts` |
| --- | --- | --- |
| Self-update | Does nothing; says once in the log that a newer version is out and that it installs by itself once versions are signed | Installs only a version whose checksum file carries a valid signature |
| `avec update` by hand | Installs on the checksum alone and says so in one line: "Installing on the checksum alone: Avec has no release key yet, so who made this version is not checked." | Refuses a version with no signature or a wrong one; nothing is installed |
| `install.sh` (the one line) | Installs on the checksum alone and says so in the same line | Refuses a version with no signature or a wrong one. It checks with the Mac's own `/usr/bin/openssl`, before it unpacks anything |
| `scripts/package-release.mjs` | Refuses to make a release | Signs the checksum file and writes the public key into the `install.sh` it ships |

The signature is ECDSA P-256 over SHA-256, made on the `.sha256` file, and checked before anything is unpacked: by `node:crypto` in Avec, and by macOS's own `/usr/bin/openssl` in `install.sh`, so nothing from the download runs to check it. (The macOS `openssl`, LibreSSL 3.3.6, cannot check Ed25519, so the key is P-256.) The private half of the key never enters the repository.

One limit, said plainly: `install.sh` is downloaded from the same release it installs. Someone who can replace that release's files can replace `install.sh` too, so its check guards against a damaged or swapped archive, not against a taken-over release. `avec update` and the self-update check with the key already on the Mac, so for an installed Avec the signature does guard against that.

## Once: make the release key

On the Mac you release from, in this repository:

```bash
npm run release:key
```

It makes an ECDSA P-256 key, writes the private half to `~/.avec-release/signing-key.pem` (a folder only you can read)
and the public half into `packages/daemon/src/release-key.ts`. It never replaces a key that is already there.

- Keep a copy of the private key somewhere safe and offline (a password manager). Whoever holds it can make a
  version every Avec installs by itself. Never put it in the repository, a chat or a shared folder.
- Commit `release-key.ts`. Releases made before that commit are not signed: they never install by themselves, and
  once the key is in, they are refused by hand too.

If the private key is ever lost or seen by someone else: put `RELEASE_PUBLIC_KEY` back to `undefined`, run
`npm run release:key` again (after moving the old file away), and release. Installed copies keep trusting the old key
until they update by hand (`avec update`).

## Each release

```bash
npm run release
```

It refuses, in one plain line, without the key, with a key inside the repository, with one that is not P-256, with one
that does not match `release-key.ts`, or when the version written in the plugin's manifests, the marketplace file and
the tool server disagree, or when a shipped file differs from the last commit. (`AVEC_RELEASE_KEY` names another key file; a folder after `--` another output folder.) It ships only what git tracks in its folders plus the canvas build, and refuses if the staged copy holds a key, a `.env`, a `.git`, Avec's own data, a package cache or Codex's program. It
writes the archive, its `.sha256`, the `.sha256.sig` signature and `install.sh` (with the public key written in) to
`output/releases/`, and prints the `gh release create` line that publishes them. Build on an Apple silicon Mac and on
an Intel Mac, and upload both architectures' files to the same release.

## Dry run (7 December 2026, with a throwaway key)

Everything above up to publishing was run end to end with a key made only for the test and deleted after, never the
real one: a scratch copy of the repository with the test key's public half, 0.5.1 and a 0.5.2 built and signed, a
loopback stand-in for GitHub, a scratch home folder and port. What worked:

- `install.sh` installed 0.5.1 on the signature; it refused a signature of another file, no signature, and a damaged
  archive, installing nothing each time.
- `avec update` from 0.5.1 to 0.5.2 with Avec running: downloaded, checked, switched, Avec started again on 0.5.2.
- A 0.5.3 whose signature did not match: "This download is not signed by Avec. Nothing was installed.", still on 0.5.2.
- `avec rollback`: back on 0.5.1, Avec running; `avec update` by hand still installs 0.5.2 after it.
- `avec update --auto --to 0.5.2`, and Avec's own idle-time update: installed 0.5.2 by itself within seconds of starting.

Not covered: the Intel build (no Intel Mac here), GitHub itself (its redirects to its asset hosts), and the plugins
being updated in a real Claude Code install (the scratch home had none).

**Size.** The archive was 265 MB (726 MB unpacked): the pinned Codex program (359 MB unpacked) and Node twice. It is now
72 MB (229 MB unpacked, of which Node is 145 MB). Node ships once: the plugin's scripts use the Node Avec runs on.
Codex's program is fetched the first time Codex is used (about 10 s, into Avec's folder, once per Codex version) and
kept only if it matches the sha512 in the release's own `package-lock.json`, which the release signature covers
(`packages/daemon/src/codex/fetch.ts`); checked with a second throwaway-key build, installed and run.
