// Writes the release key's public half into install.sh, which the release ships, so the one-line install can check
// the signature. The script in the repository has the line empty.
export function withReleaseKey(script, publicKeyPem) {
  const line = `RELEASE_KEY='${Buffer.from(publicKeyPem.trim() + '\n').toString('base64')}'`;
  if (!/^RELEASE_KEY=''$/m.test(script)) throw new Error('install.sh has no empty RELEASE_KEY line to fill.');
  return script.replace(/^RELEASE_KEY=''$/m, line);
}
