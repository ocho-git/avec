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

On the Mac you release from, in a terminal:

```bash
mkdir -p ~/.avec-release && chmod 700 ~/.avec-release && node -e "const k=require('crypto').generateKeyPairSync('ec',{namedCurve:'P-256'});require('fs').writeFileSync(process.env.HOME+'/.avec-release/signing-key.pem',k.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});console.log(k.publicKey.export({type:'spki',format:'pem'}))"
```

It writes the private key to `~/.avec-release/signing-key.pem` (readable by you alone) and prints the public key.

- Keep the private key there, and a copy somewhere safe and offline (a password manager). Whoever holds it can make a
  version every Avec installs by itself. Never put it in the repository, a chat or a shared folder.
- Paste the printed public key into `packages/daemon/src/release-key.ts` as `RELEASE_PUBLIC_KEY` and commit that.
  Releases made before that commit are not signed: they never install by themselves, and once the key is in, they are refused by hand too.

If the private key is ever lost or seen by someone else: make a new one the same way, put its public key in
`release-key.ts`, and release. Installed copies keep trusting the old key until they update by hand (`avec update`).

## Each release

```bash
AVEC_RELEASE_KEY=~/.avec-release/signing-key.pem node scripts/package-release.mjs
```

It refuses without the key, with a key inside the repository, with one that is not P-256, or with one that does not match `release-key.ts`. It
writes the archive, its `.sha256`, the `.sha256.sig` signature and `install.sh` (with the public key written in) to `output/releases/`. It also refuses when the version written in the plugin's manifests, the marketplace file and the tool server disagree. Upload all four
to the GitHub release for each architecture (run it on an Apple silicon Mac and an Intel Mac).
