#!/usr/bin/env bash
# Executed inside Ubuntu. Only the identity step receives the agent's profile and work settings.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export HOME=/home/sky
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin
export TZ="$2"
app="$HOME/sky-app"
as_sky() {
  runuser -u sky -- env HOME="$HOME" PATH="$HOME/.bun/bin:$app/bin:$PATH" TZ="$TZ" "$@"
}
create_user() {
  mkdir -p "$HOME"
  if ! id sky >/dev/null 2>&1; then
    if [ "$1" = 0 ]; then
      useradd --no-create-home --shell /bin/bash sky
    else
      useradd --no-create-home --non-unique --uid "$1" --shell /bin/bash sky
    fi
  fi
  [ "$(id -u sky)" != 0 ] || { echo 'Sky requires an unprivileged guest user.' >&2; exit 1; }
  chown -h sky:sky "$HOME"
  chmod 700 "$HOME"
}
harden_guest_state() {
  # Defense-in-depth guest boundaries: lock /home/sky and /home/sky/.sky to owner-only
  # permissions while preserving managedGuest() paths and --sky prepare worktrees under sky.
  chmod 700 "$HOME"
  if [ -d "$HOME/.sky" ]; then
    chmod 700 "$HOME/.sky"
  fi
  if [ -f "$HOME/.sky/config.jsonc" ]; then
    chmod 600 "$HOME/.sky/config.jsonc"
  fi
}
check_workspace() {
  as_sky test -w "$HOME/Sky"
  as_sky test -w "$HOME/Sky-Data"
}
tools() {
  apt-get -qq -o Acquire::Retries=3 update
  apt-get -qy -o Acquire::Retries=3 install --no-install-recommends ca-certificates curl fd-find git ripgrep socat supervisor tzdata unzip
  if [ -x /usr/bin/fdfind ] && [ ! -e /usr/local/bin/fd ]; then
    ln -s /usr/bin/fdfind /usr/local/bin/fd
  fi
}
software() {
  if [ ! -d "$app/.git" ]; then
    as_sky git clone -q --single-branch --no-tags https://github.com/skywrite/sky.git "$app"
  fi
  cd "$app"
  pin=$(cat .bun-version)
  if [ "$(as_sky bun --version 2>/dev/null || true)" != "$pin" ]; then
    case "$(uname -m)" in
      aarch64) arch=aarch64 ;;
      x86_64) arch=x64 ;;
      *) echo "Unsupported Bun architecture" >&2; exit 1 ;;
    esac
    as_sky mkdir -p "$HOME/.bun/bin"
    as_sky curl -fsSL --retry 3 "https://github.com/oven-sh/bun/releases/download/bun-v$pin/bun-linux-$arch.zip" -o /tmp/bun.zip
    as_sky unzip -oqj /tmp/bun.zip "bun-linux-$arch/bun" -d "$HOME/.bun/bin"
  fi
  test "$(as_sky bun --version)" = "$pin"
  (cd src && as_sky bun install --frozen-lockfile)
  as_sky bun install --frozen-lockfile
}
workspace() {
  check_workspace
  cd "$app"
  # The packed Git index still describes the builder's filesystem.
  as_sky git update-index -q --refresh
  if [ ! -f "$HOME/.sky/config.jsonc" ]; then
    as_sky mkdir -p -m 700 "$HOME/.sky"
    as_sky "$app/bin/sky" init --headless --timezone "$TZ" --port 9999
  fi
  harden_guest_state
  # Setup runs this step only until the notebook is ready, before the owner can change these settings.
  # The notebook is new, so this build is where its migrations start.
  (cd src && as_sky bun -e '
    import { currentInstallation } from "./lib/upgrade/current.ts"
    import { gitText } from "./lib/upgrade/git.ts"
    import { recordCheckpoint, setPolicy } from "./lib/upgrade/state.ts"
    const install = currentInstallation()
    await setPolicy(install, { mode: "autonomous", migrate: true })
    await recordCheckpoint(install, await gitText(install.code, "rev-parse", "HEAD"))
  ')
}
case "$1" in
  base)
    # A disposable builder, before any notebook, settings, accounts or sessions exist.
    create_user "$3"
    tools
    software
    test ! -e "$HOME/.sky"
    test ! -e "$HOME/Sky"
    test ! -e "$HOME/Sky-Data"
    # Flush the overlay before stopping the builder for pack create.
    sync
    ;;
  workspace)
    workspace
    ;;
  system)
    # Resume an interrupted installation made before the shared image existed.
    create_user "$(stat -c %u "$HOME/Sky")"
    check_workspace
    tools
    ;;
  sky)
    software
    workspace
    ;;
  identity)
    cd "$app/src"
    if [ -f lib/agents/guestIdentity.ts ]; then
      as_sky bun -e '
        import { installIdentity } from "./lib/agents/guestIdentity.ts"
        await installIdentity(JSON.parse(process.argv[1]))
      ' "$3"
    else
      # Older guests use the display name for routing. Keep their original key until they update.
      as_sky bun -e '
        import { readSkyConfigFile } from "./_shared-ts/config/loader.ts"
        import { setConfigValues } from "./_shared-ts/config/write.ts"
        const {name, role, folder} = JSON.parse(process.argv[1])
        const current = readSkyConfigFile()?.parsed.agent
        const display = folder ? current?.name ?? folder : name
        if (current?.name !== display || current?.role !== role)
          setConfigValues([{path:["agent","name"], value:display},{path:["agent","role"],value:role}])
      ' "$3"
    fi
    harden_guest_state
    ;;
  browser-cache)
    # Only the clean builder can supply packages to other machines. Keep Playwright's
    # exact set of signed Ubuntu packages, even on images that clean apt's usual cache.
    cd "$app/src"
    mkdir -p /tmp/debs/partial
    echo 'Dir::Cache::archives "/tmp/debs/";' > /tmp/sky-apt.conf
    APT_CONFIG=/tmp/sky-apt.conf "$HOME/.bun/bin/bun" node_modules/playwright/cli.js install-deps chromium
    as_sky bun node_modules/playwright/cli.js install chromium
    cd /tmp
    tar -cf /tmp/browser.tar debs/*.deb -C "$HOME/.cache" ms-playwright
    ;;
  browser-local)
    archive=/var/cache/sky-browser.tar
    staging=$(mktemp -d)
    trap 'rm -rf "$staging"; rm -f "$archive"' EXIT
    tar -C "$staging" -xf "$archive" --wildcards 'debs/*.deb'
    dpkg -i "$staging"/debs/*.deb
    as_sky mkdir -p -m 700 "$HOME/.cache" "$HOME/.sky/browser/private-profile"
    as_sky tar -C "$HOME/.cache" -xf "$archive" ms-playwright
    ;;
  browser)
    # A legacy guest already has a writable checkout. Never execute its Playwright as root.
    # Ubuntu 24.04 Chromium dependencies for the legacy online installer only.
    cd /
    apt-get -qq -o Acquire::Retries=3 update
    apt-get -qy --no-remove --no-install-recommends install xvfb fonts-noto-color-emoji fonts-unifont \
      libfontconfig1 libfreetype6 xfonts-cyrillic xfonts-scalable fonts-liberation fonts-ipafont-gothic \
      fonts-wqy-zenhei fonts-tlwg-loma-otf fonts-freefont-ttf libasound2t64 libatk-bridge2.0-0t64 \
      libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64 \
      libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 \
      libxkbcommon0 libxrandr2
    cd "$app/src"
    as_sky bun node_modules/playwright/cli.js install chromium
    as_sky mkdir -p -m 700 "$HOME/.sky/browser/private-profile"
    ;;
  service)
    # Root owns boot and supervisor config so the guest sky user cannot alter launch commands;
    # sky-service runs with umask 077 so sockets, browser state and credentials stay owner-only.
    mkdir -p -m 750 /var/log/sky
    chown root:sky /var/log/sky
    cat >/etc/sky-agent.conf <<'CONF'
[supervisord]
nodaemon=true
logfile=/var/log/sky/supervisor.log
pidfile=/run/sky-agent.pid
[include]
files = /etc/sky-nix.conf
[program:xvfb]
command=/usr/bin/Xvfb :99 -screen 0 1440x900x24 -nolisten tcp -ac
user=sky
autorestart=true
priority=100
stdout_logfile=/var/log/sky/xvfb.log
redirect_stderr=true
[program:sky]
command=/home/sky/sky-app/bin/sky-service
directory=/home/sky/sky-app
user=sky
umask=077
environment=DISPLAY=":99"
autorestart=true
priority=200
stdout_logfile=/var/log/sky/service.log
redirect_stderr=true
[program:web]
command=/usr/bin/socat TCP4-LISTEN:18332,reuseaddr,fork TCP4:127.0.0.1:9999
user=sky
autorestart=true
stdout_logfile=/var/log/sky/forward.log
redirect_stderr=true
CONF
    chmod 644 /etc/sky-agent.conf
    cat >/usr/local/bin/sky-boot <<'BOOT'
#!/bin/bash
export HOME=/home/sky USER=sky LOGNAME=sky DISPLAY=:99
export PATH="$HOME/.bun/bin:$HOME/sky-app/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin"
exec /usr/bin/supervisord -n -c /etc/sky-agent.conf
BOOT
    chmod 755 /usr/local/bin/sky-boot
    ;;
  *) exit 2 ;;
esac
