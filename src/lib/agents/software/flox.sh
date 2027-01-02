#!/bin/bash
# Executed only as sky-flox. The agent can traverse current/bin but can't edit either slot.
set -euo pipefail
cd "$HOME"
[ "$(id -un)" = sky-flox ] && [ "$(id -u)" != 0 ] || exit 1
exec 9>tools.lock
flock -w 30 9 || { echo 'A tool installation is still running. Retry shortly.' >&2; exit 1; }
case "$1" in
  lock) cat current/.flox/env/manifest.lock; exit ;;
  manifest) cat current/.flox/env/manifest.toml; exit ;;
esac
if [ "$1" = inspect ]; then
  for attempt in {1..50}; do
    if nix store info --json 2>/dev/null | grep -q '"trusted":0'; then
      if [ -L current ]; then cat current/.flox/env/manifest.lock; fi
      exit 0
    fi
    sleep .2
  done
  echo 'The protected Nix daemon is unavailable. Check Software & Updates.' >&2
  exit 1
fi
if [ "$2" = tools ]; then
  exec 8</etc/sky-agent.conf
  flock -n 8 || { echo 'An assignment is running. Retry updates when idle.' >&2; exit 1; }
fi
if [ "$1" = clean ]; then
  nix-store --gc >/dev/null 2>&1 || { echo 'Nix cleanup failed. Check free space and retry.' >&2; exit 1; }
  exit 0
fi

# Keep the active directory and its GC roots untouched until both platforms have a lock
# and the local environment starts. Slots stay at stable paths for Nix's indirect GC roots.
slot=a
if [ "$(readlink current || :)" = a ]; then slot=b; fi
mkdir -p -m 711 "$slot"
cd "$slot"
lock=.flox/env/manifest.lock
case "$1" in
  plan|restore)
    if [ ! -f .flox/env.json ]; then flox init --name sky-tools >&2; fi
    chmod 700 .flox
    if [ "$1" = restore ]; then
      cp /run/sky-beam.lock "$lock"
      printf '%s' "$3" >.flox/env/manifest.toml
      exit
    fi
    if [ "$2" = install ] && [ -f "$HOME/current/$lock" ]; then
      cp "$HOME/current/$lock" "$lock"
    else
      rm -f "$lock"
    fi
    printf '%s' "$3" >.flox/env/manifest.toml
    # list resolves without installing. Sky compares the whole lock, including both
    # derivations, on approval and once more immediately before publishing.
    flox list >/dev/null
    cat "$lock"
    ;;
  apply)
    digest=$3
    verify() {
      [ "$(printf %s "$(cat "$lock")" | sha256sum | cut -d' ' -f1)" = "$digest" ] ||
        { echo 'The Flox lock changed. Request a fresh plan.' >&2; exit 1; }
    }
    verify
    flox activate -c /bin/true >&2
    verify
    target=$(readlink -e ".flox/run/$(uname -m)-linux.sky-tools-run")
    [[ "$target" = /nix/store/*-environment-run ]] && [ -d "$target" ] || exit 1
    ln -sfnT "$target/bin" bin
    cd "$HOME"
    ln -sfnT "$slot" next
    mv -Tf next current
    ;;
  *) exit 1 ;;
esac
