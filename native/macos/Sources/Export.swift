import CoreGraphics
import CoreText
import Foundation

/// Render the exact authorized plain text in memory. No Print panel, keyboard input or write to the original.
func renderPDF(_ text: String) throws -> Data {
  let storage = NSMutableData()
  var page = CGRect(x: 0, y: 0, width: 612, height: 792)
  guard text.utf8.count <= 250_000, !normalized(text).isEmpty,
    let stream = CGDataConsumer(data: storage),
    let pdf = CGContext(consumer: stream, mediaBox: &page, nil)
  else {
    throw Block("Select a plain text report with up to 250 KB of content.")
  }
  let font = CTFontCreateWithName("Helvetica" as CFString, 11, nil)
  let body = NSAttributedString(
    string: text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
  let framesetter = CTFramesetterCreateWithAttributedString(body)
  let content = CGPath(rect: page.insetBy(dx: 54, dy: 54), transform: nil)
  var start = 0
  var pages = 0
  while start < body.length {
    let frame = CTFramesetterCreateFrame(
      framesetter, CFRange(location: start, length: 0), content, nil)
    let count = CTFrameGetVisibleStringRange(frame).length
    guard count > 0, pages < 100 else { throw Block("The report cannot fit within 100 PDF pages.") }
    pdf.beginPDFPage(nil)
    CTFrameDraw(frame, pdf)
    pdf.endPDFPage()
    pages += 1
    start += count
  }
  pdf.closePDF()
  guard storage.length < 9_000_000 else { throw Block("This PDF exceeds the export limit.") }
  return storage as Data
}

func uniqueRevision(_ value: String) -> String? {
  let pattern = #"(?i)\b(?:revision|rev|version)\b\.?\s*[:#-]?\s*([a-z0-9_-]+(?:\.[a-z0-9_-]+)*)"#
  guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
  let matches = regex.matches(in: value, range: NSRange(value.startIndex..., in: value))
  guard matches.count == 1, let range = Range(matches[0].range(at: 1), in: value) else {
    return nil
  }
  return String(value[range])
}

func matchDocument(_ input: Input, text: String) throws {
  if let expected = input.revision, expected != uniqueRevision(text) {
    throw Block(
      "The selected report has a different or ambiguous revision. Choose the correct window.")
  }
  if let id = input.documentId {
    let pattern =
      #"(?<![\p{L}\p{N}_-])"# + NSRegularExpression.escapedPattern(for: id) + #"(?![\p{L}\p{N}_-])"#
    if text.range(of: pattern, options: .regularExpression) == nil {
      throw Block("The report ID does not match the selected document.")
    }
  }
  if let expected = input.inputDigest, hashText(text) != expected {
    throw Block(
      "Open the exact downloaded plain text file. The window contents differ from the verified download."
    )
  }
}
