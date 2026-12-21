import AppKit
import ScreenCaptureKit
import Vision

@MainActor final class StopPanel: NSObject {
  private let panel = NSPanel(
    contentRect: NSRect(x: 40, y: 50, width: 150, height: 48), styleMask: [.nonactivatingPanel],
    backing: .buffered, defer: false)
  private let stop: () -> Void

  init(title: String, stop: @escaping () -> Void) {
    self.stop = stop
    super.init()
    let button = NSButton(title: title, target: self, action: #selector(cancelTask))
    panel.level = .floating
    panel.hidesOnDeactivate = false
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.contentView = button
    show()
  }
  func show() {
    NSApp.unhideWithoutActivation()
    panel.orderFrontRegardless()
  }
  @objc func cancelTask() { stop() }
  func dismiss() { panel.orderOut(nil) }
}

private let stopped = Block("Control stopped. Inspect the selected window before continuing.")
private let missed = Block(
  "The target moved, was covered or could not be uniquely matched. No input was issued.")

// Revocation is terminal even if the target returns or the host resumes an old request.
// All mutable state is synchronized by lock, including the event tap callback.
final class CommandGate: @unchecked Sendable {
  private let lock = NSLock()
  private var closed = false
  private var heartbeat: TimeInterval?
  func tick(_ instant: TimeInterval) {
    lock.lock()
    defer { lock.unlock() }
    heartbeat = instant
  }
  func revoke() {
    lock.lock()
    closed = true
    lock.unlock()
  }
  private func check(_ instant: TimeInterval) throws {
    guard !closed, let heartbeat, instant >= heartbeat, instant - heartbeat < 0.1 else {
      closed = true
      throw stopped
    }
  }
  func admit(_ instant: TimeInterval) throws {
    lock.lock()
    defer { lock.unlock() }
    try check(instant)
  }
  func once(_ instant: TimeInterval, send: () -> Void) throws {
    try issue(instant, final: true, send: send)
  }
  func issue(_ instant: TimeInterval, final: Bool, send: () -> Void) throws {
    lock.lock()
    defer { lock.unlock() }
    try check(instant)
    if final { closed = true }
    send()
  }
}

/// Listen on a separate run loop. A stalled main thread or caller cannot keep a revoked grant alive.
final class Takeover {
  let gate = CommandGate()
  private let parent = getppid()
  private let stamp = Int64.random(in: 1...Int64.max)
  private var tap: CFMachPort?
  private let started = DispatchSemaphore(value: 0)
  private let expiry: TimeInterval
  private let continuous: Bool
  init(continuous: Bool = false) {
    self.continuous = continuous
    expiry = ProcessInfo.processInfo.systemUptime + (continuous ? 120 : 15)
  }

  func stop() {
    gate.revoke()
    if continuous { _exit(1) }
  }

  func start() throws {
    guard CGPreflightListenEventAccess(), CGPreflightPostEventAccess() else {
      throw Block("Enable Input Monitoring and Accessibility for Sky Computer, then try again.")
    }
    Thread.detachNewThread { [self] in
      let kinds: [CGEventType] = [
        .keyDown, .keyUp, .flagsChanged, .leftMouseDown, .leftMouseUp,
        .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .mouseMoved,
        .leftMouseDragged,
        .rightMouseDragged, .otherMouseDragged, .scrollWheel,
      ]
      let mask = kinds.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
      let context = Unmanaged.passUnretained(self).toOpaque()
      guard
        let tap = CGEvent.tapCreate(
          tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
          eventsOfInterest: mask,
          callback: { _, type, event, context in
            let owner = Unmanaged<Takeover>.fromOpaque(context!).takeUnretainedValue()
            if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput
              || event.getIntegerValueField(.eventSourceUserData) != owner.stamp
            {
              owner.stop()
            }
            return Unmanaged.passUnretained(event)
          }, userInfo: context)
      else {
        started.signal()
        return
      }
      self.tap = tap
      CFRunLoopAddSource(
        CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
      CGEvent.tapEnable(tap: tap, enable: true)
      let timer = Timer(timeInterval: 0.02, repeats: true) { _ in
        self.gate.tick(ProcessInfo.processInfo.systemUptime)
      }
      RunLoop.current.add(timer, forMode: .common)
      gate.tick(ProcessInfo.processInfo.systemUptime)
      started.signal()
      CFRunLoopRun()
      stop()
    }
    guard started.wait(timeout: .now() + 1) == .success, let tap, CGEvent.tapIsEnabled(tap: tap)
    else { throw stopped }
  }

  func check() throws {
    try gate.admit(ProcessInfo.processInfo.systemUptime)
    guard getppid() == parent, let tap, CGEvent.tapIsEnabled(tap: tap), unlocked(),
      AXIsProcessTrusted(),
      CGPreflightListenEventAccess(), CGPreflightPostEventAccess(),
      ProcessInfo.processInfo.systemUptime < expiry
    else {
      stop()
      throw stopped
    }
  }

  // Post only an inseparable down/up pair, to the selected process. No keys or buttons stay held on exit.
  func post(_ events: [CGEvent], pid: pid_t, backwards: Bool = false) throws {
    try check()
    guard events.count == 2, NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
      CGEventSource.flagsState(.combinedSessionState).intersection([
        .maskControl, .maskAlternate, .maskCommand, .maskShift,
      ]).isEmpty
    else { throw stopped }
    try gate.issue(ProcessInfo.processInfo.systemUptime, final: !continuous) {
      for event in events {
        event.flags = backwards ? [.maskShift] : []
        event.setIntegerValueField(.eventSourceUserData, value: stamp)
        event.postToPid(pid)
      }
    }
  }
}

struct Projection {
  let frame: CGRect
  let image: CGSize
  func point(_ pixel: CGPoint) throws -> CGPoint {
    guard image.width > 0, image.height > 0, frame.width > 0, frame.height > 0,
      CGRect(origin: .zero, size: image).contains(pixel)
    else { throw missed }
    let point = CGPoint(
      x: frame.minX + pixel.x * frame.width / image.width,
      y: frame.minY + pixel.y * frame.height / image.height)
    guard frame.contains(point) else { throw missed }
    return point
  }
}

private func bounds(_ area: AXUIElement, _ range: NSRange) throws -> CGRect {
  var r = CFRange(location: range.location, length: range.length)
  var value: CFTypeRef?
  guard let param = AXValueCreate(.cfRange, &r),
    AXUIElementCopyParameterizedAttributeValue(
      area, kAXBoundsForRangeParameterizedAttribute as CFString, param, &value) == .success,
    let value, CFGetTypeID(value) == AXValueGetTypeID()
  else { throw missed }
  var box = CGRect.zero
  guard AXValueGetValue(value as! AXValue, .cgRect, &box) else { throw missed }
  return box
}

struct Display: Equatable {
  let number: NSNumber?
  let frame: CGRect
  let scale: CGFloat
  @MainActor static func layout() -> [Display] {
    NSScreen.screens.map {
      Display(
        number: $0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber,
        frame: $0.frame, scale: $0.backingScaleFactor)
    }
  }
}

struct WindowCapture: Equatable {
  let layout: [Display]
  let frame: CGRect
  let size: CGSize
  let window: CGWindowID
}
@MainActor
func recognize(_ target: Target, matching word: String? = nil, validate: () throws -> Void)
  async throws -> (WindowCapture, [(String, CGPoint)])
{
  guard CGPreflightScreenCaptureAccess() else {
    throw Block(
      "Allow Screen & System Audio Recording for Sky Computer in Privacy & Security to locate text."
    )
  }
  let layout = Display.layout()
  guard !layout.isEmpty, let frame = frameOf(target.window), frame.width > 0, frame.height > 0
  else { throw missed }
  let content = try await SCShareableContent.excludingDesktopWindows(
    true, onScreenWindowsOnly: true)
  let matches = content.windows.filter {
    $0.owningApplication?.processID == target.pid && $0.frame == frame && $0.title == target.title
  }
  guard matches.count == 1 else { throw missed }
  let filter = SCContentFilter(desktopIndependentWindow: matches[0])
  let config = SCStreamConfiguration()
  let scale = CGFloat(filter.pointPixelScale)
  config.width = Int(frame.width * scale)
  config.height = Int(frame.height * scale)
  config.showsCursor = false
  config.ignoreShadowsSingleWindow = true
  guard config.width > 0, config.height > 0, config.width * config.height <= 16_000_000 else {
    throw missed
  }
  try validate()
  guard Display.layout() == layout, frameOf(target.window) == frame,
    CGPreflightScreenCaptureAccess()
  else { throw missed }
  let image = try await SCScreenshotManager.captureImage(
    contentFilter: filter, configuration: config)
  let size = CGSize(width: image.width, height: image.height)
  let transform = Projection(frame: frame, image: size)
  let query = VNRecognizeTextRequest()
  query.recognitionLevel = .accurate
  query.usesLanguageCorrection = false
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([query])
  var labels = [(String, CGPoint)]()
  for result in query.results ?? [] {
    guard let best = result.topCandidates(1).first, best.confidence > 0.8,
      !best.string.isEmpty
    else { continue }
    let text = best.string
    let range = word.map { text.range(of: $0) } ?? text.startIndex..<text.endIndex
    guard let range, let box = try best.boundingBox(for: range)?.boundingBox else { continue }
    labels.append(
      (
        text,
        try transform.point(CGPoint(x: box.midX * size.width, y: (1 - box.midY) * size.height))
      ))
  }
  guard Display.layout() == layout, frameOf(target.window) == frame,
    CGPreflightScreenCaptureAccess()
  else { throw missed }
  try validate()
  return (
    WindowCapture(layout: layout, frame: frame, size: size, window: matches[0].windowID), labels
  )
}

@MainActor
func locate(_ target: Target, area: AXUIElement, text: String, word: String) async throws -> CGPoint
{
  let (capture, labels) = try await recognize(target, matching: word) {
    guard try target.editor().1 == text else { throw missed }
  }
  let points = labels.map { $0.1 }
  let frame = capture.frame
  let layout = capture.layout
  let ranges = try NSRegularExpression(
    pattern: "\\b" + NSRegularExpression.escapedPattern(for: word) + "\\b"
  )
  .matches(in: text, range: NSRange(text.startIndex..., in: text))
  guard points.count == 1, ranges.count == 1, frameOf(target.window) == frame,
    Display.layout() == layout, CGPreflightScreenCaptureAccess(),
    try bounds(area, ranges[0].range).contains(points[0]), string(area, kAXValueAttribute) == text
  else { throw missed }
  try target.check()
  return points[0]
}

private func caret(_ area: AXUIElement) throws -> CFIndex {
  guard let selected = attribute(area, kAXSelectedTextRangeAttribute),
    CFGetTypeID(selected) == AXValueGetTypeID()
  else { throw missed }
  var range = CFRange()
  guard AXValueGetValue(selected as! AXValue, .cfRange, &range), range.length == 0 else {
    throw missed
  }
  return range.location
}

@MainActor
func control(_ target: Target, input: Input, original: String, takeover: Takeover) async throws
  -> String
{
  try takeover.check()
  let gate = takeover.gate
  let pid = target.pid
  let center = NSWorkspace.shared.notificationCenter
  let monitor = center.addObserver(
    forName: NSWorkspace.didDeactivateApplicationNotification, object: nil, queue: nil
  ) { note in
    if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
      app.processIdentifier == pid
    {
      gate.revoke()
    }
  }
  defer { center.removeObserver(monitor) }
  guard target.process.activate() else { throw stopped }
  try await Task.sleep(nanoseconds: 300_000_000)
  let (area, text) = try target.editor()
  func active() throws {
    try target.check()
    let app = AXUIElementCreateApplication(target.pid)
    guard let window = attribute(app, kAXFocusedWindowAttribute), CFEqual(window, target.window),
      let focus = attribute(app, kAXFocusedUIElementAttribute), CFEqual(focus, area),
      string(area, kAXValueAttribute) == original
    else { throw missed }
  }
  try active()
  if input.action == .next {
    let before = try caret(area)
    guard before < text.utf16.count,
      let down = CGEvent(keyboardEventSource: nil, virtualKey: 124, keyDown: true),
      let up = CGEvent(keyboardEventSource: nil, virtualKey: 124, keyDown: false)
    else { throw missed }
    try active()
    try takeover.post([down, up], pid: target.pid)
    try await Task.sleep(nanoseconds: 120_000_000)
    guard (try? active()) != nil, (try? caret(area)) == before + 1 else { throw Uncertain() }
    return "The insertion point moved right once."
  }
  guard input.action == .select, let word = input.field else { throw missed }
  let layout = Display.layout()
  let frame = frameOf(target.window)
  let p = try await locate(target, area: area, text: text, word: word)
  var lastElement: AXUIElement?
  var hit: AXUIElement?
  guard
    AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit)
      == .success,
    let hit, CFEqual(hit, area),
    let down = CGEvent(
      mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left),
    let up = CGEvent(
      mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)
  else { throw missed }
  down.setIntegerValueField(.mouseEventClickState, value: 2)
  up.setIntegerValueField(.mouseEventClickState, value: 2)
  try active()
  guard layout == Display.layout(), frameOf(target.window) == frame,
    CGPreflightScreenCaptureAccess(),
    AXUIElementCopyElementAtPosition(
      AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &lastElement) == AXError.success,
    let lastHit = lastElement, CFEqual(lastHit, area)
  else { throw missed }
  try takeover.post([down, up], pid: target.pid)
  try await Task.sleep(nanoseconds: 120_000_000)
  guard (try? active()) != nil, string(area, kAXSelectedTextAttribute) == word else {
    throw Uncertain()
  }
  return "The selected word matches “" + word + "”."
}

@MainActor
func focusedWindow(_ target: Target) -> Bool {
  guard NSWorkspace.shared.frontmostApplication == target.process,
    let window = attribute(AXUIElementCreateApplication(target.pid), kAXFocusedWindowAttribute)
  else { return false }
  return CFEqual(window, target.window)
}

// Only navigation commands advertised by the current, focused AX control are eligible.
@MainActor
func navigate(
  _ target: Target, control: BoundControl, verb: String, view: WindowView, takeover: Takeover
) throws {
  try takeover.check()
  let element = control.element
  guard isSafe(element), focusedWindow(target), frameOf(target.window) == view.frame,
    view.layout == Display.layout(), frameOf(element) == control.frame
  else { throw missed }
  let pair: [CGEvent]
  switch verb {
  case "click":
    guard let frame = control.frame, view.frame.contains(frame), frame.width >= 2, frame.height >= 2
    else { throw missed }
    let point = control.point ?? CGPoint(x: frame.midX, y: frame.midY)
    var hit: AXUIElement?
    guard frame.contains(point), view.frame.contains(point),
      let down = CGEvent(
        mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point,
        mouseButton: .left),
      let up = CGEvent(
        mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point,
        mouseButton: .left),
      AXUIElementCopyElementAtPosition(
        AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit) == .success,
      let hit, CFEqual(hit, element)
    else { throw missed }
    pair = [down, up]
  case "nextField", "previousField":
    guard
      let focus = attribute(AXUIElementCreateApplication(target.pid), kAXFocusedUIElementAttribute),
      CFEqual(focus, element),
      let down = CGEvent(keyboardEventSource: nil, virtualKey: 48, keyDown: true),
      let up = CGEvent(keyboardEventSource: nil, virtualKey: 48, keyDown: false)
    else { throw missed }
    pair = [down, up]
  default: throw missed
  }
  guard focusedWindow(target), view.layout == Display.layout(),
    view.capture == nil || CGPreflightScreenCaptureAccess()
  else { throw missed }
  try takeover.post(pair, pid: target.pid, backwards: verb == "previousField")
}
