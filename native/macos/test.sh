#!/bin/sh
# Run without activating another app, reading a window or asking for permissions.
set -eu
cd "$(dirname "$0")"
./build.sh
sh Tests/buildStudio.sh
xcrun swiftc -swift-version 5 -parse-as-library -target "$(uname -m)-apple-macosx14.0" \
  -module-cache-path build/ModuleCache Sources/Protocol.swift Sources/Export.swift \
  Sources/Window.swift Sources/Control.swift Sources/Operator.swift Tests/Checks.swift -o build/Checks
build/Checks
printf '%s\n' '{"id":"88888888-1111-2222-3333-000000000000","step":0,"kind":"hello","version":3}' \
  | build/SkyComputer.app/Contents/MacOS/SkyComputer | grep '"kind":"ready"'
cd ../../src
bun -e '
  import { documentText, normalized, readArtifact } from "./lib/computerUse/files.ts"
  for (const n of [3, 77]) {
    const {data} = await readArtifact("../native/macos/build/Atlas-" + n + ".pdf")
    const text = await documentText(data, "pdf")
    const expected = "Atlas-" + n + "\nRevision " + n + "\n" + ("Approved section " + n + " for review.\n").repeat(n * 37 % 120)
    if (normalized(text) !== normalized(expected)) throw Error("Helper and host disagree about the PDF")
  }
  console.log("Checked native reports with the host PDF reader")
'
bun -e '
  import {macDriver} from "./lib/computerUse/mac/driver.ts"
  for(const [action,reason] of [["inspect","plain label"],["next","does not support"]]){
    const failure=await macDriver.select({action,objective:""},AbortSignal.timeout(5000))
      .then(session=>{session.close();return ""},error=>error.message)
    if (!failure.includes(reason)) throw Error("Unexpected helper capability or signature failure")
  }
  for(const [mode,objective,reason] of [["inspect","","Invalid desktop task"],["foreground","Navigate","supervised test build"]]){
    const failure=await macDriver.open({action:"task",mode,objective,visual:false},AbortSignal.timeout(5000))
      .then(session=>{session.close();return ""},error=>error.message)
    if (!failure.includes(reason)) throw Error("Unexpected operator capability")
  }
  console.log("Signed host and operator handshakes checked. Default foreground input is disabled.")
'
