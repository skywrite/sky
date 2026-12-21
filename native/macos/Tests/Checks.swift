import Foundation
import PDFKit

@main struct Checks {
  static func main() throws {
    precondition(
      eligibleBundle("example.Catalog") && !eligibleBundle("com.apple.Terminal")
        && !eligibleBundle("com.apple.systempreferences"))
    precondition(
      blockedControl("Send message") && blockedControl("Delete file")
        && !blockedControl("Next page"))
    let gate = CommandGate()
    var sent = 0
    gate.tick(10)
    try gate.once(10.01) { sent += 1 }
    try? gate.once(10.02) { sent += 1 }
    let continuous = CommandGate()
    continuous.tick(30)
    try continuous.issue(30.01, final: false) { sent += 1 }
    try continuous.issue(30.02, final: false) { sent += 1 }
    continuous.revoke()
    continuous.tick(30.03)
    try? continuous.issue(30.04, final: false) { sent += 1 }
    precondition(sent == 3)
    sent = 1
    let stalled = CommandGate()
    stalled.tick(10)
    try? stalled.once(10.12) { sent += 1 }
    stalled.tick(10.14)
    try? stalled.once(10.15) { sent += 1 }
    for _ in 0..<100 {
      let stopped = CommandGate()
      stopped.tick(10)
      let observed = DispatchSemaphore(value: 0)
      DispatchQueue.global(qos: .userInteractive).async {
        stopped.revoke()
        observed.signal()
      }
      // The task host cannot process cancellation until this wait has returned.
      precondition(observed.wait(timeout: .now() + 1) == .success)
      stopped.tick(10.01)
      try? stopped.once(10.02) { sent += 1 }
    }
    precondition(sent == 1)
    print("Checked one-shot dispatch, missed heartbeats and 100 independent revocations")
    var verified = 0
    for index in 1...100 {
      let repetitions = (index * 37) % 120
      let text =
        "Atlas-\(index)\nRevision \(index)\n"
        + String(repeating: "Approved section \(index) for review.\n", count: repetitions)
      let data = try renderPDF(text)
      let pdf = PDFDocument(data: data)
      let read = pdf?.string ?? ""
      guard uniqueRevision(text) == String(index), uniqueRevision(text + "\nRevision 3") == nil,
        normalized(read) == normalized(text)
      else {
        print(
          "Incorrect export", index, uniqueRevision(text) ?? "missing", data.count, read.count,
          text.count, read.prefix(110).debugDescription)
        exit(1)
      }
      if index == 3 || index == 77 {
        try data.write(to: URL(fileURLWithPath: "build/Atlas-\(index).pdf"))
      }
      verified += 1
    }
    print("Verified \(verified) synthetic reports with PDFKit")
    for x in [-2000, 0, 1920] {
      for scale in [1, 2] {
        let frame = CGRect(x: x, y: 10, width: 800, height: 560)
        let map = Projection(frame: frame, image: CGSize(width: 800 * scale, height: 560 * scale))
        let mid = try map.point(CGPoint(x: 400 * scale, y: 280 * scale))
        precondition(mid == CGPoint(x: x + 400, y: 290))
        precondition((try? map.point(CGPoint(x: -1, y: 1))) == nil)
        precondition((try? map.point(CGPoint(x: 800 * scale, y: 1))) == nil)
      }
    }
    let window = CGRect(x: -200, y: 20, width: 280, height: 300)
    let item = CGRect(x: -100, y: 40, width: 60, height: 30)
    let point = CGPoint(x: -80, y: 50)
    precondition(visibleLabel([("Atlas", point)], frame: item, window: window)?.0 == "Atlas")
    precondition(visibleLabel([("A", point), ("B", point)], frame: item, window: window) == nil)
    precondition(visibleLabel([("Password", point)], frame: item, window: window) == nil)
    precondition(
      visibleLabel([("Atlas", point)], frame: item, window: window.offsetBy(dx: 500, dy: 0)) == nil)
    let fg = try JSONDecoder().decode(
      Input.self, from: Data(#"{"action":"task","mode":"foreground","objective":"Navigate"}"#.utf8))
    precondition((try? fg.validate()) == nil)
    let invalid =
      #"{"action":"export","objective":"Export","output":"../Replace.pdf","documentId":"Atlas","revision":"7"}"#
    let req = try JSONDecoder().decode(Input.self, from: Data(invalid.utf8))
    precondition((try? req.validate()) == nil)
    precondition((try? matchDocument(req, text: "Atlas revision 70")) == nil)
    precondition((try? matchDocument(req, text: "Atlas2 revision 7")) == nil)
    try matchDocument(req, text: "Atlas revision 7")
    print("Checked mixed display scales, offscreen coordinates and ambiguous revisions")
  }
}
