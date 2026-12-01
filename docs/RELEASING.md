# Releasing Avec

Every version is signed. Avec updates itself only to a version signed with Avec's release key, and `avec update`
checks the signature before anything is unpacked. The private half of the key never enters the repository.

## Once: make the release key

On the Mac you release from, in a terminal:

```bash
mkdir -p ~/.avec-release && chmod 700 ~/.avec-release && node -e "const k=require('crypto').generateKeyPairSync('ed25519');require('fs').writeFileSync(process.env.HOME+'/.avec-release/signing-key.pem',k.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});console.log(k.publicKey.export({type:'spki',format:'pem'}))"
```

It writes the private key to `~/.avec-release/signing-key.pem` (readable by you alone) and prints the public key.

- Keep the private key there, and a copy somewhere safe and offline (a password manager). Whoever holds it can make a
  version every Avec installs by itself. Never put it in the repository, a chat or a shared folder.
- Paste the printed public key into `packages/daemon/src/release-key.ts` as `RELEASE_PUBLIC_KEY` and commit that.
  Releases made before that commit are not signed, so they never install by themselves.

If the private key is ever lost or seen by someone else: make a new one the same way, put its public key in
`release-key.ts`, and release. Installed copies keep trusting the old key until they update by hand (`avec update`).

## Each release

```bash
AVEC_RELEASE_KEY=~/.avec-release/signing-key.pem node scripts/package-release.mjs
```

It refuses without the key, with a key inside the repository, or with one that does not match `release-key.ts`. It
writes the archive, its `.sha256`, the `.sha256.sig` signature and `install.sh` to `output/releases/`. Upload all four
to the GitHub release for each architecture (run it on an Apple silicon Mac and an Intel Mac).
