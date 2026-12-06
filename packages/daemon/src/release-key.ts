// The public half of Avec's release signing key. Every release's checksum file is signed with the private half, which
// never enters the repository (see docs/RELEASING.md). `avec update` and the self-update check the signature with this
// key before anything is unpacked.
//
// Until Jip has made the key and put the public half here, there is none: the self-update stays quiet, and
// `avec update` by hand installs on the checksum alone, as before.
export const RELEASE_PUBLIC_KEY: string | undefined = undefined;
