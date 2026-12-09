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

Before it, with nothing of yours touched (each runs in a throwaway folder on its own port):

```bash
npm run e2e:claude
```

```bash
npm run e2e:two
```

`e2e:claude` runs a few short turns of the real `claude` on your PATH, signed in as you, and checks what Avec assumes about Claude Code's hooks, tools and takes. `e2e:two` runs two Macs and a room on this one. Release only when both pass.

```bash
npm run release
```

How soon other Macs notice: from this version on, each Mac's Avec asks GitHub within the hour (an Avec from before asks once a day), and `avec status`, `avec doctor` and `avec update --check` ask on the spot. An Intel Mac sees "is out, but not yet for Intel Macs" until the release has its `x64` archive.

It refuses, in one plain line, without the key, with a key inside the repository, with one that is not P-256, with one
that does not match `release-key.ts`, or when the version written in the plugin's manifests, the marketplace file and
the tool server disagree, or when a shipped file differs from the last commit. (`AVEC_RELEASE_KEY` names another key file; a folder after `--` another output folder.) It ships only what git tracks in its folders plus the canvas build, and refuses if the staged copy holds a key, a `.env`, a `.git`, Avec's own data, a package cache or Codex's program. It
writes the archive, its `.sha256`, the `.sha256.sig` signature and `install.sh` (with the public key written in) to
`output/releases/`, and prints the `gh release create` line that publishes them. Build on an Apple silicon Mac and on
an Intel Mac, and upload both architectures' files to the same release.

Before publishing, check the release against the one before it:

```bash
npm run e2e:upgrade
```

It builds the previous tag and this commit (as committed) with their own release scripts, signed with a key made for
the run and deleted after, installs the previous one with its own installer, gives it a project, a thread, a picture
and a turn, and runs its own `avec update` against a loopback stand-in for GitHub. It checks the data, the keys, the
Claude plugin, keep-alive, `avec rollback` both ways, and a fresh install through the new `install.sh`. Before the
update it also writes what a room leaves on a Mac that shares one project (the room's identity, the room cursor, a
browser trusted under the old id rule, the project's share link pointing at a stand-in room), so the new version's
handling of those is checked too. All of it in
scratch folders on a stand-in launchctl, with Claude Code on a scratch config. `-- --from v0.4.1` picks another
starting version; `-- --keep` leaves the scratch folder for a look. It needs the network once per version (`npm ci`
and Node's own download) and takes a few minutes.

After publishing, deploy the site too. The landing page shows the version it was built with, so until then avec.dev still names the old one:

```bash
npm run build -w packages/canvas && (cd packages/cloud && npx wrangler deploy)
```

## 0.4.1 to 0.5.1 (7 December 2026)

Run as above before 0.5.1 was published. Everything held after two fixes on the 0.5.1 side: 0.4.1's installer keeps
no `previous`, so `avec update --finish` (which 0.4.1 hands to the new version) now links the release it came from and
`avec rollback` works; and the one-line install failed in any Terminal set to UTF-8 (`sh` read `$version…` as one
name). What a 0.4.1 Mac does and needs:

- **Run `avec update` once, by hand.** 0.4.1 only says a new version is available; it never installs one by itself.
  From 0.5.1 on, Avec updates itself when idle.
- 0.4.1 takes exactly `avec-<version>-darwin-<arch>.tar.gz` and its `.sha256`, which every release still ships; it
  ignores the `.sig` and `install.sh` beside them, and does not check signatures. A Mac whose architecture has no
  archive in the release sees no update, which is no error.
- Its LaunchAgent (`dev.avec.daemon`) runs `<prefix>/current/...`, so after the update launchd runs 0.5.1.
- The data, the owner and agent keys, the log, kept pictures and the Claude plugin carried over; after `avec rollback`
  0.4.1 still read everything, except old versions' diffs: 0.5.1 removes the `refs/avec/*` that 0.4.1 kept in each
  project.
- Not covered: permissions given to others and a shared canvas's link (no room in the run).

## 0.5.1 to 0.5.2 (7 December 2026)

Run as above before 0.5.2 was published: 22 of 22 checks held, with no change on the 0.5.2 side. The first runs from
0.5.1 failed only in the harness: since 0.5.1 a data folder or port other than the owner's own gets a LaunchAgent
label of its own (`dev.avec.daemon.<hash>`, so a test can never touch the owner's job), and the check still looked for
`dev.avec.daemon.plist`. It now works the label out by the old version's own rule. What a 0.5.1 Mac does and needs:

- It updates itself when idle; `avec update` does it now. Its LaunchAgent runs `<prefix>/current/...`, so launchd
  runs 0.5.2 after the update.
- The data, the owner and agent keys, the log, kept pictures and the Claude plugin carried over, and `avec rollback`
  works both ways: 0.5.1 still reads everything 0.5.2 touched.
- A Mac that already shares a project keeps its owner (taken from the identity the room gave 0.5.1) and goes on
  sharing without asking anything. The room cursor kept before canvases were counted apart becomes that canvas's own.
- **Browsers trusted before need trusting once more.** A browser's id now covers its person too, so one trusted under
  0.5.1 is kept, signs nothing, and is marked to trust again on the Mac's own page.
- A Mac still on 0.5.1 keeps syncing with an updated room, but cannot carry out signed actions from room pages until it
  updates.
- Hot reload is on for every project whose `settings.json` says nothing about it; 0.5.1's settings say nothing, so it
  is on after the update.
- Checked against a stand-in room only (it answers who the Mac is linked for and notes that the Mac dials; it sends no
  welcome). Not covered: a real room's welcome, signed actions from a room page, permissions given to others, and hot
  reload actually running (that needs a simulator or a web preview).

## Rolling back below 0.6 (not yet released)

From 0.6, what a Mac sent to a canvas is kept per name it has there. A Mac that shares two projects to one canvas can
send the same entry under both names. 0.5.x then fails at start once, making its one-name index again (`outgoing_local`).
So once two projects of one Mac share a canvas, do not roll back below 0.6. A worktree moving to its project's link
never causes this: it goes up under a record of its own, and nothing it sent under its old name is sent again.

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
