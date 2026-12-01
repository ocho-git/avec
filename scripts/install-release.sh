#!/bin/sh
# Install a downloaded Avec archive. No Node, npm, Xcode build or app restart needed to unpack it.
set -eu
archive=${1:?Usage: install-release.sh /path/to/avec-VERSION-darwin-ARCH.tar.gz [install-folder]}
prefix=${2:-"$HOME/.local/share/avec"}
archive_dir=$(CDPATH= cd -- "$(dirname -- "$archive")" && pwd)
name=$(basename -- "$archive")
case "$name" in avec-*-darwin-*.tar.gz) ;; *) echo 'Expected an Avec macOS release archive.' >&2; exit 1 ;; esac
machine=$(uname -m)
case "$machine" in arm64) arch=arm64 ;; x86_64) arch=x64 ;; *) echo 'Unsupported Mac architecture.' >&2; exit 1 ;; esac
case "$name" in *-"$arch".tar.gz) ;; *) echo "Choose the $arch archive for this Mac." >&2; exit 1 ;; esac
(cd "$archive_dir" && shasum -a 256 -c "$name.sha256")
hash=$(shasum -a 256 "$archive_dir/$name" | cut -c 1-12)
mkdir -p "$prefix/releases" "$prefix/bin"
prefix=$(CDPATH= cd -- "$prefix" && pwd)
release="$prefix/releases/${name%.tar.gz}-$hash"
if [ ! -d "$release" ]; then
  stage=$(mktemp -d "$prefix/releases/.install-XXXXXX")
  trap 'rm -rf "$stage"' EXIT HUP INT TERM
  tar -xzf "$archive_dir/$name" -C "$stage"
  test -x "$stage/avec/bin/node"
  "$stage/avec/bin/node" --version
  mv "$stage/avec" "$release"
  rm -rf "$stage"
  trap - EXIT HUP INT TERM
fi
if [ -e "$prefix/current" ] && [ ! -L "$prefix/current" ]; then
  echo "$prefix/current is not an installation link; leaving it alone." >&2
  exit 1
fi
# The release being replaced is kept as `previous`, for `avec rollback`; any older one is removed.
if [ -L "$prefix/current" ]; then
  was=$(readlink "$prefix/current")
  if [ "$was" != "$release" ]; then
    ln -s "$was" "$prefix/.previous-$$"
    mv -fh "$prefix/.previous-$$" "$prefix/previous"
  fi
fi
ln -s "$release" "$prefix/.current-$$"
mv -fh "$prefix/.current-$$" "$prefix/current"
# Compared by folder name: the same folder can be spelled two ways (/var and /private/var).
keep_current=$(basename "$release")
keep_previous=$( [ -L "$prefix/previous" ] && basename "$(readlink "$prefix/previous")" || true )
for old in "$prefix"/releases/avec-*; do
  [ -d "$old" ] || continue
  name=$(basename "$old")
  [ "$name" = "$keep_current" ] && continue
  [ "$name" = "$keep_previous" ] && continue
  rm -rf "$old"
done
cat > "$prefix/bin/avec" <<'EOF'
#!/bin/sh
AVEC_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
exec "$AVEC_ROOT/current/bin/avec" "$@"
EOF
chmod +x "$prefix/bin/avec"
printf 'Installed Avec. Add this folder to PATH: %s/bin\nIn your app checkout, run: avec setup claude (or codex)\n' "$prefix"
