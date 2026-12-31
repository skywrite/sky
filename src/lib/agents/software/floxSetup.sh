#!/bin/bash
# Supplied by the owner, with a clean environment. Never execute anything from the agent's home here.
set -euo pipefail
cd /
fail() { echo "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] && [ "$(id -u sky)" -gt 0 ] || fail "Check the VM's sky account before setting up tools."
grep -qx 'ID=ubuntu' /etc/os-release && grep -qx 'VERSION_CODENAME=noble' /etc/os-release ||
  fail 'Sky tools require Ubuntu 24.04.'
install -d -m 700 /var/lib/sky-packages
state=/var/lib/sky-packages/flox-v1
exec 9>/var/lib/sky-packages/flox.lock
flock -w 30 9 || fail 'Another Flox setup is running. Retry shortly.'
if [ "$1" != image ] && [ ! -e "$state/ready" ]; then
  exec 8</etc/sky-agent.conf
  flock -n 8 || fail 'Wait for an idle agent to finish setting up portable tools.'
fi

if [ ! -e "$state/ready" ]; then
  if [ ! -d "$state" ]; then
    for path in /nix /etc/nix /etc/flox.toml /etc/sky-nix.conf /var/lib/sky-flox /usr/bin/flox /usr/bin/nix /opt/sky-nix; do
      if [ -e "$path" ] || [ -L "$path" ]; then
        fail "Existing Nix or Flox setup at $path left intact. Review it before enabling Sky tools."
      fi
    done
    for account in sky-flox sky-build sky-build1 sky-build2 sky-build3 sky-build4; do
      if getent passwd "$account" >/dev/null || getent group "$account" >/dev/null; then
        fail "Existing $account account left intact. Review it before enabling Sky tools."
      fi
    done
    mkdir -m 700 "$state"
  fi

  version=1.21.1
  case "$(dpkg --print-architecture)" in
    arm64) arch=aarch64; digest=9d7081bd1b066d7904468f3e001471ff0f5050c0c3c1926a40ca0362250a6540 ;;
    amd64) arch=x86_64; digest=39fcbc05efcc9a6622fff396dbb31f8da9b6cb86efece60d5399c7b9bdbe139e ;;
    *) fail 'Unsupported Ubuntu architecture for Flox.' ;;
  esac
  if [ ! -d /nix ]; then
    [ "$(df -Pk / | awk 'END {print $4}')" -ge 1048576 ] || fail 'Free at least 1 GiB to install Flox.'
    curl -qfsSL --proto '=https' --retry 3 -o "$state/flox.deb" \
      "https://downloads.flox.dev/by-env/stable/deb/flox-$version.$arch-linux.deb"
    echo "$digest  $state/flox.deb" | sha256sum --check --status || fail 'Flox download verification failed.'
    # Only the vendor's bootstrap store and launchers belong in this VM. Registering the
    # entire desktop package would also install sudo and a system-wide APT source.
    scratch=$(mktemp -d "$state/build.XXXXXXXX")
    trap 'rm -rf -- "$scratch"' EXIT
    dpkg-deb --extract "$state/flox.deb" "$scratch"
    for archive in nix var; do
      # Ubuntu's Supervisor already depends on Python, even on images without xz-utils.
      /usr/bin/python3 -I -c 'import lzma, shutil, sys; shutil.copyfileobj(lzma.open(sys.argv[1]), sys.stdout.buffer)' \
        "$scratch/usr/share/nix/$archive.tar.xz" | tar -xpf - --no-same-owner -C "$scratch"
    done
    install -d -m 755 /opt/sky-nix/bin /etc/nix
    install -m 755 "$scratch"/usr/bin/{nix,nix-store,flox} "$scratch/usr/sbin/nix-daemon" /opt/sky-nix/bin/
    install -m 644 "$scratch/etc/nix/flox.conf" /etc/nix/
    mv -T "$scratch/nix" /nix
    rm -f "$state/flox.deb"
  fi

  # Ubuntu containers can receive a single-user configuration from the Flox installer.
  # Never start a privileged daemon with an empty build-users-group.
  getent group sky-build >/dev/null || groupadd --system sky-build
  for i in 1 2 3 4; do
    id "sky-build$i" >/dev/null 2>&1 ||
      useradd --system -M -d /var/empty -s /usr/sbin/nologin -g sky-build -G sky-build "sky-build$i"
  done
  id sky-flox >/dev/null 2>&1 ||
    useradd --system -U -M -d /var/lib/sky-flox -s /usr/sbin/nologin sky-flox
  [ "$(id -u sky-flox)" -gt 0 ] && [ "$(id -u sky-flox)" != "$(id -u sky)" ] ||
    fail 'The Flox installer needs its own unprivileged account.'
  install -d -o sky-flox -g sky-flox -m 711 /var/lib/sky-flox
  chown root:sky-build /nix/store
  chmod 1775 /nix/store
  cat >/etc/nix/nix.conf <<'CONF'
include flox.conf
build-users-group = sky-build
max-jobs = 2
sandbox = true
allowed-users = root sky-flox
trusted-users = root
experimental-features = nix-command flakes
CONF
  echo 'disable_metrics = true' >/etc/flox.toml
  cat >/etc/sky-nix.conf <<'CONF'
[program:sky-nix]
command=/usr/bin/env -i HOME=/root USER=root PATH=/opt/sky-nix/bin:/usr/bin:/bin /opt/sky-nix/bin/nix-daemon --daemon
priority=50
autorestart=true
stdout_logfile=/var/log/sky/nix.log
redirect_stderr=true
CONF
  /opt/sky-nix/bin/flox --version | grep -Fxq "$version"
  touch "$state/ready"
fi
if [ "$1" = image ]; then sync; exit 0; fi

# Older guests already have a running supervisor. Attach the daemon for subsequent boots
# without replacing the configuration inode used by the assignment lock.
if ! grep -Fqx 'files = /etc/sky-nix.conf' /etc/sky-agent.conf; then
  grep -q '^\[include\]' /etc/sky-agent.conf && fail 'Review the existing Supervisor includes before enabling Flox.'
  printf '\n[include]\nfiles = /etc/sky-nix.conf\n' >>/etc/sky-agent.conf
fi
if ! runuser -u sky-flox -- env HOME=/var/lib/sky-flox NIX_REMOTE=daemon /opt/sky-nix/bin/nix store info >/dev/null 2>&1; then
  echo start
fi
