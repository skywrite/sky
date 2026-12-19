#!/bin/bash
# Supplied by the owner on each exec. No executable, config or working directory under /home/sky.
set -euo pipefail
cd /
fail() { echo "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] && [ "$(id -u sky)" -gt 0 ] || fail "Check the VM's sky account before installing packages."
grep -qx 'ID=ubuntu' /etc/os-release && grep -qx 'VERSION_CODENAME=noble' /etc/os-release ||
  fail 'Software management requires a supported Ubuntu 24.04 guest.'
dir=/run/sky-packages
install -d -m 755 "$dir" "$dir/empty"
exec 9>"$dir/lock"
flock -w 30 9 || fail 'Another package operation is running. Retry shortly.'
step=$1
shift
if [ "$step" = inspect ]; then
  uname -r
  df -Pk / | awk 'END {print $4}'
  dpkg-query -W -f='${db:Status-Status}\t${Package}\t${Version}\n' | awk '$1=="installed" {print $2, $3}' | sort
  exit
fi

kind=$1
shift
if [ "$kind" != install ]; then
  exec 8</etc/sky-agent.conf
  flock -xn 8 || fail 'An assignment is running. Retry maintenance when the agent is idle.'
fi
case "$(dpkg --print-architecture)" in
  arm64) mirror=https://ports.ubuntu.com/ubuntu-ports; security=$mirror ;;
  amd64) mirror=https://archive.ubuntu.com/ubuntu; security=https://security.ubuntu.com/ubuntu ;;
  *) fail 'Unsupported guest architecture.' ;;
esac
source_line() {
  echo "deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] $1 $2 main restricted universe multiverse"
}
{
  source_line "$mirror" noble
  source_line "$security" noble-security
  if [ "$kind" != security ]; then source_line "$mirror" noble-updates; fi
} > "$dir/ubuntu.list"

# Keep this cache independent of the guest's normal package sources and preferences.
cat > "$dir/apt.conf" <<'CONF'
Dir::Etc::sourcelist "/run/sky-packages/ubuntu.list";
Dir::Etc::sourceparts "/run/sky-packages/empty";
Dir::Etc::preferences "/dev/null";
Dir::Etc::preferencesparts "/run/sky-packages/empty";
Dir::Cache::pkgcache "";
Dir::Cache::srcpkgcache "";
APT::Get::AllowUnauthenticated "false";
Acquire::AllowInsecureRepositories "false";
Acquire::Retries "2";
APT::Update::Error-Mode "any";
APT::Get::List-Cleanup "false";
DPkg::Lock::Timeout "45";
DPkg::Options { "--force-confdef"; "--force-confold"; };
#clear DPkg::Pre-Install-Pkgs;
DPkg::Pre-Install-Pkgs { "/run/sky-packages/verify"; };
DPkg::Tools::Options::/run/sky-packages/verify::Version "2";
CONF
apt=(apt-get -c "$dir/apt.conf" -q --no-install-recommends)
if [ "$step" = plan ]; then
  "${apt[@]}" update >/dev/null
fi
audit=$(dpkg --audit)
if [ -n "$audit" ] && [ "$kind" != install ] && [ "$step" = plan ] && [ -s /var/lib/sky-packages/pending ]; then
  # Only finish the exact signed packages admitted by the previous locked transaction.
  # Never run an unrelated pending maintainer script on a guest's install request.
  dpkg-query -W -f='${db:Status-Status}\t${Package}\t${Version}\n' |
    awk '$1 != "installed" && $1 != "config-files" && $1 != "not-installed" {print $1, $2, $3}' > "$dir/incomplete"
  while read -r status name version; do
    case "$status" in
      unpacked|half-configured) awk -v n="$name" -v v="$version" '$1==n && $3==v {found=1} END {exit !found}' \
        /var/lib/sky-packages/pending || fail "Check the interrupted installation of $name before retrying." ;;
      triggers-pending|triggers-awaited) ;;
      *) fail "Ubuntu needs manual repair for $name. Check the VM before retrying." ;;
    esac
  done < "$dir/incomplete"
  [ ! -s "$dir/incomplete" ] || dpkg --force-confdef --force-confold --configure --pending >/dev/null
  audit=$(dpkg --audit)
fi
[ -z "$audit" ] || fail "Ubuntu reports unfinished package configuration. Run Check for updates now in Profile first. $audit"
if [ "$step" = plan ]; then rm -f /var/lib/sky-packages/pending; fi
"${apt[@]}" check >/dev/null
[ "$(df -Pk / | awk 'END {print $4}')" -ge 524288 ] || fail 'Free at least 512 MiB in the VM and retry.'

case "$kind" in
  install)
    [ "$#" -gt 0 ] && [ "$#" -le 32 ] || fail 'Request 1 to 32 packages.'
    # APT also understands patterns, actions and paths. Only accept exact binary package names.
    apt-cache -c "$dir/apt.conf" pkgnames > "$dir/names"
    for name in "$@"; do
      [[ "$name" =~ ^[a-z0-9][a-z0-9+.-]+$ ]] && [[ "$name" != *- ]] && grep -Fxq -- "$name" "$dir/names" ||
        fail "No exact Ubuntu package named $name. Check the name and try again."
    done
    action=(install "$@") ;;
  weekly|security) action=(upgrade --with-new-pkgs) ;;
  *) fail 'Unsupported operation.' ;;
esac

if [ "$step" = plan ]; then
  "${apt[@]}" --simulate "${action[@]}" > "$dir/simulation"
  awk '
    /^Remv |^Purg / {print "remove",$2; next}
    /^Inst / {
      old="-"; i=3
      if ($3 ~ /^\[/) {old=substr($3,2,length($3)-2); i=4}
      if ($i !~ /^\(/ || $0 !~ / Ubuntu:24\.04\/noble/) exit 1
      print $2,old,substr($i,2)
    }
  ' "$dir/simulation" | sort | while read -r name old version; do
    if [ "$name" = remove ]; then fail "This change would remove $old. Review the conflict in Ubuntu."; fi
    if [ "$old" != - ] && ! dpkg --compare-versions "$old" lt "$version"; then
      fail "Review the proposed downgrade of $name in Ubuntu."
    fi
    echo "$name $old $version"
  done
  exit
fi
[ "$step" = apply ] || fail 'Unsupported operation.'
# Version 2 runs inside APT's lock, before the first dpkg invocation. Pin the exact old and
# new versions the owner saw, including indirect dependencies. Reject any other action.
cat > "$dir/verify" <<'VERIFY'
#!/bin/bash
set -euo pipefail
cd /run/sky-packages
read -r header
[ "$header" = 'VERSION 2' ]
while IFS= read -r line && [ -n "$line" ]; do :; done
while read -r name old direction version file; do
  case "$file" in
    '**CONFIGURE**') continue ;;
    /*.deb) [ "$direction" = '<' ] || exit 1; echo "$name $old $version" ;;
    *) exit 1 ;;
  esac
done | sort > actual
[ "$(sha256sum actual | cut -d' ' -f1)" = "$(cat expected)" ] ||
  { echo 'Package versions changed. Request a fresh plan.' >&2; exit 1; }
install -d -m 700 /var/lib/sky-packages
install -m 600 actual /var/lib/sky-packages/pending
VERIFY
chmod 700 "$dir/verify"
printf '%s\n' "$SKY_PLAN" > "$dir/expected"
"${apt[@]}" -y --no-remove "${action[@]}" > "$dir/result"
if [ "$kind" = weekly ]; then "${apt[@]}" clean; fi
"${apt[@]}" check >/dev/null
[ -z "$(dpkg --audit)" ] || fail 'Ubuntu reports an incomplete installation. Check the VM before retrying.'
rm -f /var/lib/sky-packages/pending
