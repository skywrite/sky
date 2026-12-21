import AppKit
import ApplicationServices

struct OperatorAction: Decodable {
  let ref: Int
  let verb: String
  let text: String?
}

private func bounded(_ value: String?, limit: Int = 160) -> String? {
  guard let value, !value.isEmpty, value.utf16.count <= limit,
    value.range(of: #"[\p{Cc}\p{Cf}]"#, options: .regularExpression) == nil
  else { return nil }
  return value
}

private func labelOf(_ item: AXUIElement) -> String? {
  bounded(string(item, kAXTitleAttribute)) ?? bounded(string(item, kAXDescriptionAttribute))
}

private func parentLabel(_ item: AXUIElement) -> String? {
  var node = item
  for _ in 0..<4 {
    guard let parent = attribute(node, kAXParentAttribute),
      CFGetTypeID(parent) == AXUIElementGetTypeID()
    else { break }
    node = parent as! AXUIElement
    if string(node, kAXRoleAttribute) == kAXWindowRole { break }
    if !isSafe(node) { break }
    if let label = labelOf(node) { return label }
  }
  return nil
}

// The public representation never contains a live handle, path, geometry or arbitrary command.
struct Item: Codable, Equatable {
  let ref: Int
  let role: String
  var label: String
  let parent: String?
  let value: String?
  let selected: Bool?
  let focused: Bool?
  let enabled: Bool
  var actions: [String]
  var visual: Bool?
}

struct BoundControl {
  var item: Item
  var point: CGPoint?
  let element: AXUIElement
  let frame: CGRect?
}

struct WindowView {
  let token = UUID().uuidString
  let scope: String
  let frame: CGRect
  var capture: WindowCapture?
  let layout: [Display]
  var controls: [BoundControl]
  let truncated: Bool

  func payload(_ target: Target) throws -> [String: Any] {
    let version =
      target.process.bundleURL.flatMap {
        Bundle(url: $0)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
      } ?? "unknown"
    let data = try JSONEncoder().encode(controls.map(\.item))
    return [
      "token": token, "scope": scope, "app": target.name,
      "bundle": target.process.bundleIdentifier!,
      "configuration": target.name + " " + version + " on "
        + ProcessInfo.processInfo.operatingSystemVersionString,
      "window": target.title, "controls": try JSONSerialization.jsonObject(with: data),
      "truncated": truncated,
    ]
  }

  func same(_ fresh: WindowView) -> Bool {
    !truncated && !fresh.truncated && frame == fresh.frame && scope == fresh.scope
      && layout == fresh.layout && capture == fresh.capture
      && controls.count == fresh.controls.count
      && zip(controls, fresh.controls).allSatisfy {
        $0.item == $1.item && $0.point == $1.point && $0.frame == $1.frame
          && CFEqual($0.element, $1.element)
      }
  }
}

let unavailable = Block(
  "The chosen control is unavailable or protected. Check the window before continuing.")
private let roles: Set<String> = [
  kAXButtonRole, kAXRadioButtonRole, kAXCheckBoxRole, kAXTextFieldRole,
  kAXTextAreaRole, kAXStaticTextRole, kAXSliderRole, kAXScrollBarRole, kAXRowRole, kAXCellRole,
  kAXPopUpButtonRole, kAXMenuButtonRole, kAXDisclosureTriangleRole, kAXImageRole, "AXLink", "AXTab",
  "AXIncrementor",
]

func controlValue(_ element: AXUIElement, _ role: String) -> String? {
  let raw = attribute(element, kAXValueAttribute)
  if let n = raw as? NSNumber { return n.stringValue }
  if let text = raw as? String {
    if text.isEmpty { return "" }
    let summary =
      role == kAXTextAreaRole
      ? text.components(separatedBy: .newlines).joined(separator: " ") : text
    guard let clean = bounded(summary, limit: 320),
      !protectedText(clean)
    else { return nil }
    return clean
  }
  return nil
}

// AppKit tables often expose the row name only through the first cell and selection on the table.
private func rowName(_ row: AXUIElement) -> String? {
  var node = row
  for _ in 0..<3 {
    guard let child = (attribute(node, kAXChildrenAttribute) as? [AXUIElement])?.first,
      isSafe(child), attribute(child, "AXHidden") as? Bool != true,
      let role = string(child, kAXRoleAttribute),
      [kAXCellRole, kAXGroupRole, kAXStaticTextRole].contains(role)
    else { return nil }
    if let name = labelOf(child) ?? bounded(controlValue(child, role)) { return name }
    node = child
  }
  return nil
}

private func rowContainer(_ row: AXUIElement) -> AXUIElement? {
  guard let parent = attribute(row, kAXParentAttribute),
    CFGetTypeID(parent) == AXUIElementGetTypeID()
  else { return nil }
  let table = parent as! AXUIElement
  guard let role = string(table, kAXRoleAttribute),
    [kAXTableRole, kAXOutlineRole, kAXListRole].contains(role),
    let selected = attribute(table, kAXSelectedRowsAttribute) as? [AXUIElement],
    selected.count <= 1,
    writable(table, kAXSelectedRowsAttribute)
  else { return nil }
  return table
}

@MainActor func observeWindow(_ target: Target, mode: String) throws -> WindowView {
  guard let frame = frameOf(target.window), let bundle = target.process.bundleIdentifier else {
    throw unavailable
  }
  let scope = hashText([bundle, target.title, target.document ?? ""].joined(separator: "\u{0}"))
  var controls = [BoundControl]()
  var truncated = false
  for element in try target.controls() {
    guard let role = string(element, kAXRoleAttribute), roles.contains(role),
      attribute(element, "AXHidden") as? Bool != true
    else { continue }
    if controls.count == 160 {
      truncated = true
      break
    }
    let value = controlValue(element, role)
    let parent = parentLabel(element)
    let visibleName =
      role == kAXRowRole
      ? rowName(element) : (role == kAXStaticTextRole || role == kAXCellRole ? bounded(value) : nil)
    let label =
      labelOf(element) ?? visibleName ?? bounded(string(element, kAXIdentifierAttribute)) ?? role
    let enabled = attribute(element, kAXEnabledAttribute) as? Bool == true
    let actions = operatorActions(
      element, role: role, label: label, parent: parent, value: value, mode: mode, enabled: enabled)
    let item = Item(
      ref: controls.count + 1, role: role, label: label, parent: parent, value: value,
      selected: attribute(element, kAXSelectedAttribute) as? Bool,
      focused: attribute(element, kAXFocusedAttribute) as? Bool, enabled: enabled, actions: actions)
    controls.append(BoundControl(item: item, element: element, frame: frameOf(element)))
  }
  try target.check()
  return WindowView(
    scope: scope, frame: frame, layout: Display.layout(), controls: controls, truncated: truncated)
}

func visibleLabel(_ labels: [(String, CGPoint)], frame: CGRect, window: CGRect) -> (
  String, CGPoint
)? {
  guard window.contains(frame), frame.width >= 2, frame.height >= 2 else { return nil }
  let matches = labels.filter { frame.contains($0.1) }
  guard matches.count == 1, let match = matches.first, let label = bounded(match.0),
    !blockedControl(label), !protectedText(label)
  else { return nil }
  return (label, match.1)
}

@MainActor func inspected(_ target: Target, mode: String, visual: Bool) async throws -> WindowView {
  var view = try observeWindow(target, mode: mode)
  let missing = view.controls.indices.filter {
    let control = view.controls[$0]
    return labelOf(control.element) == nil
      && [
        kAXButtonRole, kAXRadioButtonRole, kAXDisclosureTriangleRole, kAXCellRole, kAXImageRole,
        "AXTab",
      ].contains(control.item.role)
  }
  guard visual, !missing.isEmpty, !view.truncated else { return view }
  let (capture, labels) = try await recognize(target) {
    guard view.same(try observeWindow(target, mode: mode)) else { throw unavailable }
  }
  view.capture = capture
  for i in missing {
    guard let frame = view.controls[i].frame,
      let (label, point) = visibleLabel(labels, frame: frame, window: view.frame),
      missing.filter({ view.controls[$0].frame?.contains(point) == true }).count == 1
    else { continue }
    let item = view.controls[i].item
    view.controls[i].item.actions = operatorActions(
      view.controls[i].element, role: item.role, label: label, parent: item.parent,
      value: item.value, mode: mode, enabled: item.enabled)
    view.controls[i].item.label = label
    view.controls[i].item.visual = true
    view.controls[i].point = point
  }
  return view
}

private func writable(_ item: AXUIElement, _ key: String) -> Bool {
  var result = DarwinBoolean(false)
  return AXUIElementIsAttributeSettable(item, key as CFString, &result) == .success
    && result.boolValue
}

func blockedControl(_ words: String) -> Bool {
  let unsafe =
    #"(?i)\b(send|publish|post|reply|share|invite|sign|login|log in|delete|remove|trash|purchase|buy|pay|transfer|allow|grant|install|execute|run|password|passkey|submit|erase|upload|download|security|permission|token|secret|verification|shell|terminal|script|macro|sudo|command|launch|print|save|export|import|rename|close|quit|confirm|accept|approve|ok|apply|connect|sync|move|reset|clear|address bar|url)\b"#
  return words.range(of: unsafe, options: .regularExpression) != nil
}

func operatorActions(
  _ element: AXUIElement, role: String, label: String, parent: String?, value: String?,
  mode: String, enabled: Bool
) -> [String] {
  guard mode != "inspect", enabled else { return [] }
  // Unnamed buttons and rows cannot support meaningful approval or proof.
  if [kAXButtonRole, kAXRowRole, kAXCheckBoxRole, kAXRadioButtonRole].contains(role), label == role
  {
    return []
  }
  let words = [
    label, parent, string(element, kAXIdentifierAttribute), string(element, kAXSubroleAttribute),
  ].compactMap { $0 }.joined(separator: " ")
  guard !blockedControl(words) else { return [] }
  var actions = [String]()
  let subrole = string(element, kAXSubroleAttribute) ?? ""
  if [
    "AXCloseButton", "AXMinimizeButton", "AXFullScreenButton", "AXZoomButton", "AXDefaultButton",
    "AXCancelButton", "AXSecureTextField",
  ].contains(subrole) {
    return []
  }
  if mode == "foreground" {
    if [kAXTextFieldRole, kAXRowRole, kAXRadioButtonRole, kAXDisclosureTriangleRole, "AXTab"]
      .contains(role), frameOf(element) != nil
    {
      actions.append("click")
    }
    if attribute(element, kAXFocusedAttribute) as? Bool == true, role == kAXTextFieldRole {
      actions += ["nextField", "previousField"]
    }
    return actions
  }
  var names: CFArray?
  AXUIElementCopyActionNames(element, &names)
  let supported = names as? [String] ?? []
  if role == kAXRowRole, attribute(element, kAXSelectedAttribute) as? Bool == false,
    writable(element, kAXSelectedAttribute) || rowContainer(element) != nil
  {
    actions.append("select")
  }
  if role == kAXScrollBarRole, writable(element, kAXValueAttribute), let raw = value,
    let current = Double(raw), current >= 0, current <= 1
  {
    if current < 1 { actions.append("scrollDown") }
    if current > 0 { actions.append("scrollUp") }
  }
  if role == kAXSliderRole || role == "AXIncrementor" {
    if supported.contains(kAXIncrementAction) { actions.append("increment") }
    if supported.contains(kAXDecrementAction) { actions.append("decrement") }
  }
  if [kAXTextFieldRole, kAXTextAreaRole].contains(role), let value,
    string(element, kAXValueAttribute) == value, writable(element, kAXValueAttribute)
  {
    actions.append("replace")
  }
  if [kAXButtonRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXDisclosureTriangleRole, "AXTab"]
    .contains(role),
    supported.contains(kAXPressAction)
  {
    actions.append("press")
  }
  return actions
}

private struct PreparedStep {
  let view: WindowView
  let control: BoundControl
  let action: OperatorAction
  let started = ProcessInfo.processInfo.systemUptime
}

private func resolve(_ action: OperatorAction, in view: WindowView) throws -> BoundControl {
  guard !view.truncated, action.ref > 0, action.ref <= view.controls.count else {
    throw unavailable
  }
  let bound = view.controls[action.ref - 1]
  let selected = bound.item
  guard selected.ref == action.ref, selected.enabled, selected.actions.contains(action.verb),
    view.controls.filter({
      $0.item.label == selected.label && $0.item.role == selected.role
        && $0.item.parent == selected.parent
    }).count == 1
  else { throw unavailable }
  if action.verb == "replace" {
    guard let replacement = bounded(action.text, limit: 320), !protectedText(replacement),
      action.text != selected.value
    else { throw unavailable }
  } else if action.text != nil {
    throw unavailable
  }
  return bound
}

private func requiresReview(_ action: OperatorAction, _ item: Item) -> Bool {
  switch action.verb {
  case "scrollDown", "scrollUp", "select", "click", "nextField", "previousField": return false
  case "press":
    return ![kAXRadioButtonRole, kAXDisclosureTriangleRole, "AXTab"].contains(item.role)
  case "replace": return true
  default: return true
  }
}

@MainActor private func review(_ action: OperatorAction, _ item: Item, _ target: Target) throws {
  let description =
    target.name + " — " + target.title + "\n"
    + [item.parent, item.label, item.role].compactMap { $0 }.joined(separator: " / ")
  var effect = action.verb
  if let text = action.text { effect = "Replace “" + (item.value ?? "") + "” with “" + text + "”" }
  try confirm(
    "Sky · Review one action",
    description + "\n\n" + effect
      + "\n\nThe app may save changes immediately. Only allow a local change you recognize.",
    button: "Allow once")
  NSApp.hide(nil)
}

// A return code from AX is not a receipt. Once called, even an error may represent an applied change.
@MainActor private func submit(_ prepared: PreparedStep) throws {
  let element = prepared.control.element
  let action = prepared.action
  let status: AXError
  switch action.verb {
  case "replace":
    guard let text = action.text else { throw unavailable }
    status = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFString)
  case "select":
    if writable(element, kAXSelectedAttribute) {
      status = AXUIElementSetAttributeValue(
        element, kAXSelectedAttribute as CFString, kCFBooleanTrue)
    } else if let table = rowContainer(element) {
      status = AXUIElementSetAttributeValue(
        table, kAXSelectedRowsAttribute as CFString, [element] as CFArray)
    } else {
      throw unavailable
    }
  case "scrollDown", "scrollUp":
    guard let value = prepared.control.item.value, let number = Double(value) else {
      throw unavailable
    }
    let next = min(1, max(0, number + (action.verb == "scrollDown" ? 0.6 : -0.6)))
    status = AXUIElementSetAttributeValue(
      element, kAXValueAttribute as CFString, NSNumber(value: next))
  case "increment": status = AXUIElementPerformAction(element, kAXIncrementAction as CFString)
  case "decrement": status = AXUIElementPerformAction(element, kAXDecrementAction as CFString)
  case "press": status = AXUIElementPerformAction(element, kAXPressAction as CFString)
  default: throw unavailable
  }
  if status != .success { throw Uncertain() }
}

@MainActor func operateWindow(
  _ target: Target, input: Input, previous: NSRunningApplication?, select: Request,
  request: inout Request?
) async throws {
  guard let mode = input.mode else { throw unavailable }
  NSApp.hide(nil)
  try await Task.sleep(nanoseconds: 200_000_000)
  try target.check()
  let takeover = mode == "foreground" ? Takeover(continuous: true) : nil
  var lostFocus: NSObjectProtocol?
  var focusTimer: Timer?
  if let takeover {
    try takeover.start()
    guard target.process.activate() else { throw unavailable }
    try await Task.sleep(nanoseconds: 250_000_000)
    guard focusedWindow(target) else {
      throw Block("Bring the chosen window to the front and try again.")
    }
    let pid = target.pid
    let gate = takeover.gate
    lostFocus = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didDeactivateApplicationNotification, object: nil, queue: nil
    ) { note in
      if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
        app.processIdentifier == pid
      {
        gate.revoke()
        _exit(1)
      }
    }
    focusTimer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
      MainActor.assumeIsolated {
        if !focusedWindow(target) {
          gate.revoke()
          _exit(1)
        }
      }
    }
  }
  defer {
    focusTimer?.invalidate()
    if let lostFocus { NSWorkspace.shared.notificationCenter.removeObserver(lostFocus) }
  }
  func snapshot() async throws -> WindowView {
    try await inspected(target, mode: mode, visual: input.visual == true)
  }
  let stop = StopPanel(title: "Stop · " + target.name, stop: { _exit(1) })
  defer { stop.dismiss() }
  var observed: WindowView?
  var prepared: PreparedStep?
  var count = 0
  func inputCounts() -> [UInt32] {
    let events: [CGEventType] = [
      .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel,
    ]
    return events.map { CGEventSource.counterForEventType(.hidSystemState, eventType: $0) }
  }
  var activity = inputCounts()
  func checkFocus() throws {
    try takeover?.check()
    if takeover != nil && !focusedWindow(target) { throw unavailable }
    if mode == "background"
      && (NSWorkspace.shared.frontmostApplication != previous
        || (previous == target.process && activity != inputCounts()))
    {
      throw Block(
        "The active application changed or you took over the target. Check the desktop before continuing."
      )
    }
  }
  try checkFocus()
  try reply(select, ["kind": "opened"])
  for step in 2...128 {
    let current = try await Task.detached { try receive(step, select.id) }.value
    request = current
    try target.check()
    try checkFocus()
    switch current.kind {
    case "observe":
      prepared = nil
      let fresh = try await snapshot()
      observed = fresh
      try reply(current, ["kind": "observation", "view": try fresh.payload(target)])
    case "prepare":
      guard let view = observed, view.token == current.token, let action = current.command,
        prepared == nil, mode != "inspect", count < 8
      else { throw unavailable }
      observed = nil
      let control = try resolve(action, in: view)
      guard view.same(try await snapshot()) else {
        try reply(current, ["kind": "stale"])
        continue
      }
      try checkFocus()
      if requiresReview(action, control.item) {
        try review(action, control.item, target)
        activity = inputCounts()
        stop.show()
        try await Task.sleep(nanoseconds: 200_000_000)
        try checkFocus()
        guard view.same(try await snapshot()) else {
          throw Block("The control changed during approval. Select the window again.")
        }
      }
      prepared = PreparedStep(view: view, control: control, action: action)
      try reply(current, ["kind": "prepared"])
    case "dispatch":
      guard let grant = prepared, let attempt = current.attempt,
        attempt.range(of: #"^[a-f0-9]{64}-[1-9][0-9]*$"#, options: .regularExpression) != nil
      else { throw unavailable }
      prepared = nil
      guard grant.view.same(try await snapshot()),
        ProcessInfo.processInfo.systemUptime - grant.started < 8
      else {
        throw Block("The approved control changed or expired. No input was sent.")
      }
      try checkFocus()
      count += 1
      if let takeover {
        try navigate(
          target, control: grant.control, verb: grant.action.verb, view: grant.view,
          takeover: takeover)
      } else {
        try submit(grant)
      }
      try reply(current, ["kind": "submitted"])
    default: throw unavailable
    }
  }
}
