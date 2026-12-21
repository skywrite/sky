import AppKit
import Foundation

// Standalone synthetic editor for supervised Accessibility testing. Only event types go to the harness.
@main struct AtlasStudio {
  @MainActor static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    var windows: [NSWindow] = []
    for index in 0..<3 {
      let frame = NSRect(x: 80 + index * 180, y: 260 - index * 40, width: 520, height: 340)
      let window = NSWindow(
        contentRect: frame, styleMask: [.titled, .closable, .resizable], backing: .buffered,
        defer: false)
      window.title = ["Atlas report A", "Atlas report B", "Atlas protected"][index]
      window.isReleasedWhenClosed = false
      let scroll = NSScrollView(frame: NSRect(x: 20, y: 120, width: 480, height: 200))
      let editor = NSTextView(frame: scroll.bounds)
      editor.isRichText = false
      editor.string = "Atlas\nRevision \(7 + index)\nSummary for review."
      editor.setAccessibilityLabel("Report")
      scroll.documentView = editor
      window.contentView?.addSubview(scroll)
      for offset in 0..<2 {
        let duplicate = NSTextField(labelWithString: "Example \(offset + 1)")
        duplicate.setAccessibilityLabel("Status")
        duplicate.frame = NSRect(x: 20 + offset * 180, y: 80, width: 160, height: 24)
        window.contentView?.addSubview(duplicate)
      }
      if index < 2 {
        let search = NSSearchField(frame: NSRect(x: 20, y: 25, width: 170, height: 28))
        search.setAccessibilityLabel("Search")
        let toggle = NSButton(checkboxWithTitle: "Show archived", target: nil, action: nil)
        toggle.frame = NSRect(x: 202, y: 25, width: 170, height: 28)
        window.contentView?.addSubview(search)
        window.contentView?.addSubview(toggle)
      }
      if index == 2 {
        let protected = NSSecureTextField(frame: NSRect(x: 20, y: 20, width: 240, height: 32))
        protected.stringValue = "synthetic-protected"
        window.contentView?.addSubview(protected)
      }
      windows.append(window)
      window.makeKeyAndOrderFront(nil)
    }
    let monitor = NSEvent.addLocalMonitorForEvents(matching: [
      .keyDown, .keyUp, .leftMouseDown, .leftMouseUp, .scrollWheel,
    ]) { event in
      let entry = "window \(event.windowNumber) event \(event.type.rawValue)\n"
      try? FileHandle.standardError.write(contentsOf: Data(entry.utf8))
      return event
    }
    app.activate()
    withExtendedLifetime((monitor, windows)) { app.run() }
  }
}
