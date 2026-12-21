import AppKit
import CryptoKit
import Foundation

struct Block: Error {
  let message: String
  init(_ message: String) { self.message = message }
}
struct Uncertain: Error {}

enum Action: String, Codable, CaseIterable {
  case task, inspect, preview, export, locate, select, next, review
  static var supported: [Action] {
    #if SKY_FOREGROUND
      return allCases
    #else
      return allCases.filter { $0 != .next && $0 != .select }
    #endif
  }
}

struct Request: Decodable {
  let version: Int
  let id: String
  let step: Int
  let kind: String
  let input: Input?
  let attempt: String?
  let token: String?
  let command: OperatorAction?
}

struct Input: Decodable {
  let action: Action
  let mode: String?
  let visual: Bool?
  let objective: String
  let app, field, documentId, revision, output, inputDigest, inputFile, details: String?

  func validate() throws {
    guard Action.supported.contains(action) else {
      throw Block(
        "Foreground input is unavailable in this build. Please complete that step yourself.")
    }
    if action == .task {
      guard let mode, ["inspect", "background", "foreground"].contains(mode), !objective.isEmpty,
        objective.utf16.count <= 2000,
        objective.range(of: #"[\p{Cc}\p{Cf}]"#, options: .regularExpression) == nil,
        (app?.utf16.count ?? 0) <= 160, inputFile == nil, details == nil
      else { throw Block("Invalid desktop task.") }
      #if !SKY_FOREGROUND
        if mode == "foreground" {
          throw Block("Foreground input requires the supervised test build.")
        }
      #endif
      return
    }
    let items = [objective, app, field, documentId, revision, output].compactMap { $0 }
    guard
      items.allSatisfy({
        !$0.isEmpty && $0.utf16.count <= 120
          && $0.range(of: #"[\p{Cc}\p{Cf}]"#, options: .regularExpression) == nil
      })
    else {
      throw Block("Choose a short, plain label for this operation.")
    }
    if inputDigest != nil || inputFile != nil {
      guard let inputFile, inputFile.hasPrefix("/"), inputDigest?.count == 64, documentId != nil,
        revision != nil,
        [.inspect, .preview, .export].contains(action)
      else { throw Block("Missing verified document.") }
    }
    if action == .review {
      guard let details, !details.isEmpty, details.utf16.count < 5000 else {
        throw Block("Review is incomplete.")
      }
    }
    if action == .export || action == .preview {
      guard let output,
        output.range(
          of: #"^[A-Za-z0-9][A-Za-z0-9 ._-]*\.[pP][dD][fF]$"#, options: .regularExpression) != nil,
        documentId != nil, revision != nil
      else { throw Block("Specify a report, revision and new PDF name.") }
    }
    if action == .locate || action == .select {
      guard let field, field.range(of: #"^[a-zA-Z0-9]{2,40}$"#, options: .regularExpression) != nil
      else {
        throw Block("Choose one unique word in the text.")
      }
    }
  }
}

func hashText(_ text: String) -> String {
  SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}

func normalized(_ text: String) -> String {
  text.precomposedStringWithCanonicalMapping.split(whereSeparator: { $0.isWhitespace }).joined(
    separator: " ")
}

func receive(_ expected: Int, _ id: String? = nil) throws -> Request {
  var bytes = [CChar](repeating: 0, count: 65538)
  guard fgets(&bytes, Int32(bytes.count), stdin) != nil else { exit(0) }
  let line = String(cString: bytes)
  guard line.hasSuffix("\n"),
    let request = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)),
    request.version == 3, request.step == expected, UUID(uuidString: request.id) != nil,
    id == nil || request.id == id
  else { throw Block("The computer task protocol changed. Update Sky.") }
  return request
}

func reply(_ request: Request, _ result: [String: Any]) throws {
  let message: [String: Any] = [
    "version": 3, "step": request.step, "id": request.id, "result": result,
  ]
  var bytes = try JSONSerialization.data(
    withJSONObject: message, options: [.withoutEscapingSlashes])
  guard bytes.count <= 12_010_000 else { throw Block("The result exceeds the local size limit.") }
  bytes.append(10)
  try FileHandle.standardOutput.write(contentsOf: bytes)
}

func unlocked() -> Bool {
  guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
    session["kCGSSessionOnConsoleKey"] as? Bool == true
  else { return false }
  return session["CGSSessionScreenIsLocked"] as? Bool != true
}

@MainActor func confirm(_ title: String, _ message: String, button: String, view: NSView? = nil)
  throws
{
  guard unlocked() else { throw Block("Unlock the Mac before selecting a window.") }
  let alert = NSAlert()
  alert.messageText = title
  alert.informativeText = message
  alert.accessoryView = view
  alert.addButton(withTitle: "Cancel")
  alert.addButton(withTitle: button)
  NSApp.activate()
  guard alert.runModal() == .alertSecondButtonReturn, unlocked() else {
    throw Block("Local approval was declined. The requested operation did not start.")
  }
}
