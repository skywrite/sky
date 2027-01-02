#!/bin/bash
# Run as sky in a maintenance boot. The host never unpacks a guest-controlled archive.
set -euo pipefail
[ "$(id -un)" = sky ] && [ "$(id -u)" -ne 0 ]
umask 077
work=$2
archive=$work/home.tar
verify_home() {
  for path in .sky .sky/config.jsonc .bun sky-app; do
    [ ! -L "$path" ] || { echo "Restore the original $path before beaming." >&2; exit 1; }
  done
  test -f .sky/config.jsonc && test -x .bun/bin/bun && test -x sky-app/bin/sky-service ||
    { echo 'Check the guest configuration and Sky installation before beaming.' >&2; exit 1; }
}
cd "$HOME"
case "$1" in
  save)
    verify_home
    tar --one-file-system --exclude=./Sky --exclude=./Sky-Data --exclude=./.cache \
      --exclude=./.bun/install/cache --exclude=./.local/share/Trash -cpf "$archive" .
    sha256sum "$archive" | cut -d' ' -f1
    ;;
  restore)
    printf '%s  %s\n' "$3" "$archive" | sha256sum --check --status ||
      { echo 'The transferred home archive failed verification.' >&2; exit 1; }
    mkdir "$work/incoming" "$work/prior"
    cd "$work/incoming"
    tar --no-same-owner -xpf "$archive"
    verify_home
    for mount in Sky Sky-Data .cache; do
      [ ! -e "$mount" ] && [ ! -L "$mount" ] || exit 1
    done
    tar -df "$archive"
    cd "$HOME"
    # Replace the whole tree so deletions survive a return trip. Never move the virtiofs mounts.
    shopt -s dotglob nullglob
    for path in *; do
      case "$path" in Sky|Sky-Data|.cache) continue ;; esac
      mv -T -- "$path" "$work/prior/$path"
    done
    for path in "$work"/incoming/*; do mv -T -- "$path" "./${path##*/}"; done
    verify_home
    test -w Sky && test -w Sky-Data || exit 1
    # Only the disposable staging copy on this clone. The parked disk is still intact.
    rm -rf -- "$work/prior" "$archive"
    rmdir "$work/incoming"
    sync
    ;;
  *) exit 2 ;;
esac
