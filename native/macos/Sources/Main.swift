import AppKit
import Foundation

@main struct Helper {
  @MainActor static func main() {
    let parent = getppid()
    guard parent > 1 else { return }
    let start = ProcessInfo.processInfo.systemUptime
    let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInteractive))
    timer.schedule(deadline: .now(), repeating: .milliseconds(50))
    timer.setEventHandler {
      if getppid() != parent || ProcessInfo.processInfo.systemUptime - start > 120 { _exit(1) }
    }
    timer.resume()
    var request: Request?
    do {
      let hello = try receive(0)
      request = hello
      guard hello.kind == "hello" else { throw Block("Expected a version handshake.") }
      try reply(hello, ["kind": "ready", "capabilities": Action.supported.map(\.rawValue)])
      let select = try receive(1, hello.id)
      request = select
      guard select.kind == "select", let input = select.input else { throw Block("Choose a task.") }
      try input.validate()
      guard unlocked() else { throw Block("An unlocked Mac session is required.") }
      let lockMonitor = DispatchSource.makeTimerSource(queue: .global(qos: .userInteractive))
      lockMonitor.schedule(deadline: .now(), repeating: .milliseconds(200))
      let checkPermission = input.action != .review && AXIsProcessTrusted()
      lockMonitor.setEventHandler {
        if !unlocked() || (checkPermission && !AXIsProcessTrusted()) { _exit(1) }
      }
      lockMonitor.resume()
      let app = NSApplication.shared
      app.setActivationPolicy(.accessory)
      Task { @MainActor in
        defer {
          withExtendedLifetime((timer, lockMonitor)) {}
          exit(0)
        }
        do {
          try await session(input, select: select, request: &request)
        } catch { failure(error, request) }
      }
      app.run()
    } catch { failure(error, request) }
  }

  static func failure(_ error: Error, _ request: Request?) {
    guard let request else { return }
    if let block = error as? Block {
      try? reply(request, ["kind": "blocked", "message": block.message])
    } else {
      try? reply(request, ["kind": "uncertain", "message": "Check the window before continuing."])
    }
  }

  @MainActor static func session(_ input: Input, select: Request, request: inout Request?)
    async throws
  {
    let previous = NSWorkspace.shared.frontmostApplication
    if input.action == .review {
      try confirm(
        "Sky · Review once", input.objective + "\n\n" + (input.details ?? ""),
        button: "Approve once")
      try reply(
        select,
        [
          "kind": "selected",
          "selection": ["app": "Sky", "window": "Local review", "answer": "Reviewed"],
        ])
      return
    }
    let target = try Target.choose(input)
    if input.action == .task {
      try await operateWindow(
        target, input: input, previous: previous, select: select, request: &request)
      return
    }
    let takeover = [.next, .select].contains(input.action) ? Takeover() : nil
    try takeover?.start()
    defer { takeover?.stop() }
    let version =
      target.process.bundleURL.flatMap {
        Bundle(url: $0)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
      } ?? "unknown"
    var info = [
      "app": target.name, "window": target.title,
      "configuration": target.name + " " + version + " on "
        + ProcessInfo.processInfo.operatingSystemVersionString,
    ]
    var original = ""
    if input.action == .inspect {
      let answer = try target.inspect(input.field)
      if input.documentId != nil || input.inputDigest != nil || input.revision != nil {
        let (_, text) = try target.editor()
        try matchDocument(input, text: text)
        info["digest"] = hashText(text)
      }
      try confirm(
        "Share this answer with Sky?", target.name + " — " + target.title + "\n\n" + answer,
        button: "Share answer")
      guard try target.inspect(input.field) == answer else {
        throw Block("The answer changed. Inspect the window again.")
      }
      if let digest = info["digest"], hashText(try target.editor().1) != digest {
        throw Block("The selected report changed. Inspect it again.")
      }
      info["answer"] = answer
    } else {
      let (area, text) = try target.editor()
      try matchDocument(input, text: text)
      original = text
      info["digest"] = hashText(text)
      info["textDigest"] = hashText(normalized(text))
      info["revision"] = uniqueRevision(text)
      if let range = text.range(
        of: #"(?i)\b(revision|rev|version)\b(?=\.?\s*[:#-]?\s*[a-z0-9])"#,
        options: .regularExpression)
      {
        info["heading"] = text[range].lowercased()
      }
      info["answer"] = "Matched the selected document."
      if input.action == .locate {
        guard let word = input.field else { throw Block("Specify a visible word.") }
        _ = try await locate(target, area: area, text: text, word: word)
        info["answer"] = "Located “" + word + "” once in the selected text area."
      }
    }
    NSApp.hide(nil)
    if input.action == .export {
      try await Task.sleep(nanoseconds: 200_000_000)
      guard NSWorkspace.shared.frontmostApplication == previous else {
        throw Block("The frontmost app changed. Check your work and choose the window again.")
      }
    }
    try target.check()
    try reply(select, ["kind": "selected", "selection": info])
    guard [.export, .next, .select].contains(input.action) else { return }
    let granted = ProcessInfo.processInfo.systemUptime
    let stop = StopPanel(
      title: "Stop · " + target.name,
      stop: {
        if let takeover { takeover.stop() } else { _exit(1) }
      })
    defer { stop.dismiss() }
    let perform = try await Task.detached { try receive(2, select.id) }.value
    request = perform
    guard perform.kind == "perform", let attempt = perform.attempt, !attempt.isEmpty,
      attempt.count <= 100,
      ProcessInfo.processInfo.systemUptime - granted < 12, try target.editor().1 == original
    else {
      throw Block("The grant expired or the selected text changed. Select the window again.")
    }
    if input.action == .export {
      let snapshot = original
      let bytes = try await Task.detached { try renderPDF(snapshot) }.value
      guard try target.editor().1 == original, NSWorkspace.shared.frontmostApplication == previous
      else {
        throw Block("The document or frontmost application changed. No file was published.")
      }
      try reply(
        perform,
        [
          "kind": "verified",
          "performed": [
            "answer": "Rendered the selected report.", "pdf": bytes.base64EncodedString(),
          ],
        ])
      let publish = try await Task.detached { try receive(3, select.id) }.value
      request = publish
      guard publish.kind == "publish", ProcessInfo.processInfo.systemUptime - granted < 20,
        try target.editor().1 == original, NSWorkspace.shared.frontmostApplication == previous
      else {
        throw Block("Publication stopped because the window changed or approval expired.")
      }
      try reply(publish, ["kind": "publish"])
    } else {
      guard let takeover else { throw Block("No foreground grant.") }
      let answer = try await control(target, input: input, original: original, takeover: takeover)
      try reply(perform, ["kind": "verified", "performed": ["answer": answer]])
    }
  }
}
