#!/bin/sh
# Avec in one line:  curl -fsSL https://github.com/ocho-git/avec/releases/latest/download/install.sh | sh
# Downloads the newest version for this Mac, checks it before running anything, installs it in ~/.local/share/avec,
# puts avec on your PATH, starts it at login and installs the Claude plugin. Each change outside its own folder is
# said as it is made, with how to undo it.
#
# Everything is inside one function, called on the very last line: a download cut short runs nothing at all.
set -eu

avec_install() {
  repo=ocho-git/avec
  base=${AVEC_INSTALL_BASE:-https://github.com}
  api=${AVEC_INSTALL_API:-https://api.github.com}
  prefix="$HOME/.local/share/avec"
  case "$(uname -s)" in Darwin) ;; *) echo 'Avec runs on a Mac.' >&2; return 1 ;; esac
  case "$(uname -m)" in arm64) arch=arm64 ;; x86_64) arch=x64 ;; *) echo 'Avec does not run on this kind of Mac.' >&2; return 1 ;; esac
  tag=$(curl -fsSL -H 'accept: application/vnd.github+json' "$api/repos/$repo/releases/latest" | sed -n 's/.*"tag_name": *"\(v[0-9][0-9.]*\)".*/\1/p' | head -n 1)
  [ -n "$tag" ] || { echo 'Could not find the newest version of Avec. Try again.' >&2; return 1; }
  version=${tag#v}
  name="avec-$version-darwin-$arch.tar.gz"
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT HUP INT TERM
  echo "Downloading Avec $version…"
  curl -fsSL -o "$work/$name" "$base/$repo/releases/download/$tag/$name"
  curl -fsSL -o "$work/$name.sha256" "$base/$repo/releases/download/$tag/$name.sha256"
  (cd "$work" && shasum -a 256 -c "$name.sha256" >/dev/null 2>&1) || { echo 'The download was damaged. Nothing was installed. Try again.' >&2; return 1; }
  # The installer comes from the archive that was just checked.
  tar -xzf "$work/$name" -C "$work" avec/scripts/install-release.sh
  sh "$work/avec/scripts/install-release.sh" "$work/$name" "$prefix" >/dev/null
  echo "Installed Avec $version in $prefix. To remove it: rm -rf \"$prefix\""
  line="export PATH=\"$prefix/bin:\$PATH\""
  for rc in "$HOME/.zshrc" "$HOME/.bash_profile"; do
    [ -e "$rc" ] || [ "$rc" = "$HOME/.zshrc" ] || continue
    if ! grep -qF "$prefix/bin" "$rc" 2>/dev/null; then
      printf '\n# Avec\n%s\n' "$line" >> "$rc"
      echo "Added avec to your PATH in $rc (two lines marked # Avec; delete them to undo)."
    fi
  done
  if [ "${AVEC_INSTALL_SKIP_SETUP:-}" != 1 ]; then
    # Says itself what it changes: starting at login (undo: avec uninstall-agent) and the Claude plugin.
    (cd "$HOME" && "$prefix/bin/avec" setup claude --no-project)
  fi
  echo "Avec $version is installed. Open a new terminal, then open a project in Claude and type /avec."
}

avec_install "$@"
