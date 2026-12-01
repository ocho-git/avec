#!/bin/sh
# Avec in one line:  curl -fsSL https://raw.githubusercontent.com/ocho-git/avec/main/scripts/install.sh | sh
# Downloads the newest release for this Mac, checks its checksum, installs it in ~/.local/share/avec, puts avec on
# your PATH, keeps it running at login and installs the Claude plugin. Nothing is run before the checksum matches.
set -eu
repo=ocho-git/avec
base=${AVEC_INSTALL_BASE:-https://github.com}
api=${AVEC_INSTALL_API:-https://api.github.com}
prefix="$HOME/.local/share/avec"
case "$(uname -s)" in Darwin) ;; *) echo 'Avec runs on a Mac.' >&2; exit 1 ;; esac
case "$(uname -m)" in arm64) arch=arm64 ;; x86_64) arch=x64 ;; *) echo 'Unsupported Mac architecture.' >&2; exit 1 ;; esac
tag=$(curl -fsSL -H 'accept: application/vnd.github+json' "$api/repos/$repo/releases/latest" | sed -n 's/.*"tag_name": *"\(v[0-9][0-9.]*\)".*/\1/p' | head -n 1)
[ -n "$tag" ] || { echo 'Could not find the newest Avec release.' >&2; exit 1; }
version=${tag#v}
name="avec-$version-darwin-$arch.tar.gz"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM
echo "Downloading Avec $version…"
curl -fsSL -o "$work/$name" "$base/$repo/releases/download/$tag/$name"
curl -fsSL -o "$work/$name.sha256" "$base/$repo/releases/download/$tag/$name.sha256"
(cd "$work" && shasum -a 256 -c "$name.sha256" >/dev/null) || { echo 'The download does not match its checksum. Nothing was installed.' >&2; exit 1; }
# The installer comes from the archive that was just checked.
tar -xzf "$work/$name" -C "$work" avec/scripts/install-release.sh
sh "$work/avec/scripts/install-release.sh" "$work/$name" "$prefix" >/dev/null
line="export PATH=\"$prefix/bin:\$PATH\""
for rc in "$HOME/.zshrc" "$HOME/.bash_profile"; do
  [ -e "$rc" ] || [ "$rc" = "$HOME/.zshrc" ] || continue
  grep -qF "$prefix/bin" "$rc" 2>/dev/null || printf '\n# Avec\n%s\n' "$line" >> "$rc"
done
if [ "${AVEC_INSTALL_SKIP_SETUP:-}" != 1 ]; then
  (cd "$HOME" && "$prefix/bin/avec" setup claude --no-project)
fi
echo "Avec $version is installed. Open a project in Claude and type /avec."
