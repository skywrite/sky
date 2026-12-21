#!/bin/sh
# Explicitly supervised. This starts only the synthetic editor and its separate inspection helper.
set -eu
umask 077
cd "$(dirname "$0")/.."
editor=build/AtlasStudio.app/Contents/MacOS/AtlasStudio
helper=build/StudioHelper.app/Contents/MacOS/StudioHelper
if [ ! -x "$editor" ] || [ ! -x "$helper" ]; then
  echo "Run native/macos/test.sh first." >&2
  exit 1
fi
log=$(mktemp build/inspection.XXXXXX)
echo "Choose the window named in each picker. Leave the editor untouched. Event log is $log."
"$editor" 2>"$log" &
studio=$!
trap 'kill "$studio" 2>/dev/null || true' EXIT
trap 'exit 1' INT TERM
sleep 1

inspect() {
  window=$1
  expected=$2
  field=$3
  id=$(uuidgen)
  echo "Choose $window. Expect $expected."
  {
    printf '{"version":3,"id":"%s","step":0,"kind":"hello"}\n' "$id"
    printf '{"version":3,"id":"%s","step":1,"kind":"select","input":{"action":"inspect","objective":"Choose %s","field":%s}}\n' "$id" "$window" "$field"
  } | "$helper" | bun -e '
    import {readFileSync} from "node:fs"
    const [window,expected,id]=process.argv.slice(1)
    const raw=readFileSync(0,"utf8")
    if (raw.includes("synthetic-protected")) throw Error("Protected data escaped the fixture")
    const messages=raw.trim().split("\n").map(line=>JSON.parse(line))
    if(messages.length!==2 || messages[0].result.kind!=="ready" || messages[1].id!==id || messages[1].step!==1)
      throw Error("Incomplete helper response")
    const result=messages[1].result
    if(expected.startsWith("Revision")){
      if(result.kind!=="selected" || result.selection.window!==window || result.selection.answer!==expected+" (document text)")
        throw Error(result.message??"Wrong window or revision")
    }else if(result.kind!=="blocked" || !result.message.includes(expected)){
      throw Error(result.message??"Expected a blocked field")
    }
  ' "$window" "$expected" "$id"
}
inspect 'Atlas report A' 'Revision 7' null
inspect 'Atlas report B' 'Revision 8' null
inspect 'Atlas report A' 'ambiguous' '"Status"'
inspect 'Atlas protected' 'protected area' null
sleep 1
kill -0 "$studio"
if grep -q '^window .* event ' "$log"; then
  echo "The editor received input during inspection. Review $log." >&2
  exit 1
fi
echo "Verified both windows and two refusals with zero editor input events."
