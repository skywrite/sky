import AppKit
import ApplicationServices

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else {
    return nil
  }
  return value
}

func string(_ element: AXUIElement, _ key: String) -> String? {
  attribute(element, key) as? String
}

func frameOf(_ element: AXUIElement) -> CGRect? {
  guard let pos = attribute(element, kAXPositionAttribute),
    let size = attribute(element, kAXSizeAttribute),
    CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
  else { return nil }
  var origin = CGPoint.zero
  var extent = CGSize.zero
  guard AXValueGetValue(pos as! AXValue, .cgPoint, &origin),
    AXValueGetValue(size as! AXValue, .cgSize, &extent)
  else { return nil }
  return CGRect(origin: origin, size: extent)
}

#if ATLAS_STUDIO
  private let textEdit = "org.skywrite.fixture.AtlasStudio"
  private let allowedApps = [textEdit]
#else
  private let textEdit = "com.apple.TextEdit"
  private let allowedApps = [
    textEdit, "com.apple.Preview", "com.apple.iWork.Pages", "com.apple.iWork.Keynote",
    "com.apple.iWork.Numbers", "com.apple.calculator",
  ]
#endif
// The broad picker is limited to signed regular apps and excludes brokers and execution surfaces.
func eligibleBundle(_ bundle: String) -> Bool {
  guard bundle.range(of: #"^[a-zA-Z0-9.-]{2,160}$"#, options: .regularExpression) != nil else {
    return false
  }
  let denied = [
    "terminal", "iterm", "warp", "alacritty", "kitty", "ghostty", "wezterm", "powershell",
    "scripteditor", "automator", "shortcuts", "xcode", "vscode", "codeoss", "cursor", "jetbrains",
    "sublime", "password", "keychain", "authenticator", "security", "loginwindow",
    "systempreferences", "systemsettings", "installer", "softwareupdate", "wallet", "crypto",
    "bitwarden", "lastpass", "dashlane", "browser", "safari", "firefox", "chrome", "brave",
    "msedge", "skywrite", "openai", "codex", "remotedesktop", "screensharing", "console",
  ]
  return !denied.contains(where: { bundle.lowercased().contains($0) })
}

private let changed = Block(
  "The selected window changed, closed or became ambiguous. Select it again.")
func protectedText(_ text: String) -> Bool {
  text.range(
    of:
      #"(?i)password|passkey|verification code|one.time code|secret|credential|authenticator|bearer\s+\S+|private key|api.?key|passcode|access.token|recovery code|security code|card number|(?:\d[ -]?){14,19}|\b(?:sk-|ghp_|xox[baprs]-)[A-Za-z0-9_-]{12,}"#,
    options: .regularExpression) != nil
}

func isSafe(_ item: AXUIElement) -> Bool {
  if attribute(item, "AXProtectedContent") as? Bool == true { return false }
  if string(item, kAXSubroleAttribute) == kAXSecureTextFieldSubrole { return false }
  let label = [kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute].compactMap {
    string(item, $0)
  }.joined(separator: " ")
  return !protectedText(label)
}

struct Target {
  let process: NSRunningApplication
  let name: String
  let window: AXUIElement
  let title: String
  let document: String?
  var pid: pid_t { process.processIdentifier }
  var isEditor: Bool { process.bundleIdentifier == textEdit }

  func check() throws {
    guard unlocked(), AXIsProcessTrusted(), !process.isTerminated,
      let live = NSRunningApplication(processIdentifier: pid), live == process,
      string(window, kAXTitleAttribute) == title, string(window, kAXDocumentAttribute) == document,
      string(window, kAXSubroleAttribute) == kAXStandardWindowSubrole,
      attribute(window, kAXMinimizedAttribute) as? Bool == false, isSafe(window),
      (attribute(window, "AXSheets") as? [AXUIElement] ?? []).isEmpty,
      let windows = attribute(AXUIElementCreateApplication(pid), kAXWindowsAttribute)
        as? [AXUIElement],
      windows.contains(where: { CFEqual($0, window) }),
      windows.filter({ string($0, kAXTitleAttribute) == title }).count == 1
    else { throw changed }
  }

  @MainActor static func choose(_ input: Input) throws -> Target {
    let options =
      [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    guard AXIsProcessTrustedWithOptions(options) else {
      throw Block(
        "Allow Accessibility for Sky Computer in System Settings → Privacy & Security on this Mac, then try again."
      )
    }
    var choices: [Target] = []
    for app in NSWorkspace.shared.runningApplications {
      guard let bundle = app.bundleIdentifier,
        app.processIdentifier != getpid(), app.activationPolicy == .regular,
        input.action == .task || allowedApps.contains(bundle),
        let location = app.bundleURL?.resolvingSymlinksInPath().path,
        let name = app.localizedName,
        input.app == nil || input.app?.lowercased() == name.lowercased(),
        input.action == .task || input.action == .inspect || bundle == textEdit
      else { continue }
      #if ATLAS_STUDIO
        let studio = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent(
          "AtlasStudio.app")
        guard location == studio.resolvingSymlinksInPath().path else { continue }
      #else
        if input.action == .task && !eligibleBundle(bundle) { continue }
        guard location.hasPrefix("/System/Applications/") || location.hasPrefix("/Applications/")
        else { continue }
        // Check the running code against its identifier and signing chain.
        var code: SecCode?
        var requirement: SecRequirement?
        let attrs = [kSecGuestAttributePid: app.processIdentifier] as CFDictionary
        let anchor = input.action == .task ? "anchor apple generic" : "anchor apple"
        let rule = anchor + " and identifier \"" + bundle + "\""
        guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &code) == errSecSuccess, let code,
          SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess,
          let requirement,
          SecCodeCheckValidity(code, [], requirement) == errSecSuccess
        else { continue }
      #endif
      let owner = AXUIElementCreateApplication(app.processIdentifier)
      AXUIElementSetMessagingTimeout(owner, 0.35)
      for window in attribute(owner, kAXWindowsAttribute) as? [AXUIElement] ?? [] {
        guard let title = string(window, kAXTitleAttribute), !title.isEmpty,
          title.utf16.count < (input.action == .task ? 160 : 190),
          title.range(of: #"[\p{Cc}\p{Cf}]"#, options: .regularExpression) == nil
        else { continue }
        let target = Target(
          process: app, name: name, window: window, title: title,
          document: string(window, kAXDocumentAttribute))
        if let path = input.inputFile {
          guard target.isEditor, let value = target.document, let url = URL(string: value),
            url.isFileURL,
            url.standardizedFileURL.path == URL(fileURLWithPath: path).standardizedFileURL.path
          else { continue }
        }
        if (try? target.check()) != nil { choices.append(target) }
      }
    }
    guard !choices.isEmpty else {
      if input.action == .task {
        throw Block(
          "No eligible native window is available. Open the requested app, dismiss dialogs, unminimize it and try again. Use browser_task for websites."
        )
      }
      if input.inputFile != nil {
        throw Block(
          "Open the verified download in TextEdit, then select its window. Sky has not changed the file."
        )
      }
      throw Block(
        "No eligible window is available. Open the report in TextEdit, close any sheets and unminimize it."
      )
    }
    let labels = choices.map { $0.name + " — " + $0.title }
    let picker = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 450, height: 30))
    picker.addItem(withTitle: "Choose a window")
    for (index, label) in labels.enumerated() {
      picker.addItem(withTitle: "\(index + 1). \(label)")
    }
    let scope: String
    switch input.action {
    case .task:
      let access =
        input.mode == "inspect"
        ? "Read controls only."
        : input.mode == "foreground"
          ? "Bring this window forward to navigate using clicks and Tab. Move the mouse or press a key to stop."
          : "Use Accessibility for scoped actions without activating the target."
      scope =
        access
        + " Share the selected window title, accessible labels and short field values with Sky’s reasoning model, which may be remote. Up to eight changes. Only choose a window you trust."
        + (input.visual == true
          ? " Allow repeated captures of this window only. Sky recognizes missing labels on this Mac and shares those labels with the model. No images leave the Mac."
          : "")
    case .export:
      scope =
        "Read the full text locally and create a plain text PDF on your Desktop named \(input.output!). The original stays unchanged."
    case .preview:
      scope =
        "Check the report locally for an export to Desktop/\(input.output!). No file will be written."
    case .locate:
      scope =
        "Capture the selected window once. Look for “\(input.field!)” locally. No image leaves this Mac."
    case .select:
      scope =
        "Capture this window locally and double-click “\(input.field!)” in TextEdit. Sky will move the pointer. Move the mouse or press a key to stop."
    case .next:
      scope =
        "Move the insertion point right once in TextEdit. Press a key or move the mouse to stop."
    case .inspect:
      let binding = input.documentId != nil || input.inputDigest != nil || input.revision != nil
      scope =
        "Read \(input.field ?? "the revision") locally. "
        + (binding ? "Check the full report locally. " : "")
        + "Review the exact answer before sharing it with Sky."
    case .review: throw changed
    }
    try confirm(
      "Sky · Choose a window", scope + "\n\nRequested task\n" + input.objective,
      button: "Allow once", view: picker)
    let index = picker.indexOfSelectedItem - 1
    guard choices.indices.contains(index), labels.filter({ $0 == labels[index] }).count == 1 else {
      throw Block(
        "Choose one unambiguous window. Rename or close windows with identical titles first.")
    }
    let selected = choices[index]
    try selected.check()
    return selected
  }

  func controls() throws -> [AXUIElement] {
    try check()
    var stack = [window]
    var result = [AXUIElement]()
    while let item = stack.popLast() {
      guard result.count < 500, stack.count < 500 else {
        throw Block(
          "This window has too many controls to identify a unique field. Choose a simpler view.")
      }
      guard isSafe(item),
        ![kAXSheetRole, kAXDrawerRole, "AXWebArea"].contains(string(item, kAXRoleAttribute) ?? "")
      else {
        throw Block("A protected area or embedded page is present. Complete that step yourself.")
      }
      result.append(item)
      stack.append(contentsOf: attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? [])
    }
    return result
  }

  func editor() throws -> (AXUIElement, String) {
    guard isEditor else { throw Block("Use a plain text document in TextEdit for this action.") }
    let areas = try controls().filter { string($0, kAXRoleAttribute) == kAXTextAreaRole }
    guard areas.count == 1, let area = areas.first, let value = string(area, kAXValueAttribute),
      !value.isEmpty, value.utf8.count <= 250_000
    else {
      throw Block("Choose a single readable TextEdit document up to 250 KB.")
    }
    return (area, value)
  }

  func inspect(_ field: String?) throws -> String {
    if let field {
      let items = try controls().filter { item in
        let role = string(item, kAXRoleAttribute)
        return [kAXStaticTextRole, kAXTextFieldRole, kAXTextAreaRole].contains(role)
          && [kAXTitleAttribute, kAXDescriptionAttribute].contains { string(item, $0) == field }
      }
      guard items.count == 1, let value = string(items[0], kAXValueAttribute), !value.isEmpty,
        value.utf16.count < 300,
        value.range(of: #"[\p{Cc}\p{Cf}]"#, options: .regularExpression) == nil
      else {
        throw Block(
          "The field was missing, ambiguous, protected or too long to share. Choose a different field."
        )
      }
      let role = string(items[0], kAXRoleAttribute) ?? "field"
      return field + " (" + role + ") — " + value
    }
    let text: String
    if isEditor {
      text = try editor().1
    } else {
      text = try controls().filter { string($0, kAXRoleAttribute) == kAXStaticTextRole }
        .compactMap { string($0, kAXValueAttribute) }.joined(separator: "\n")
    }
    guard let revision = uniqueRevision(text) else {
      throw Block("The document exposes no unique revision. Specify an accessible field label.")
    }
    return "Revision " + revision + (isEditor ? " (document text)" : " (static text)")
  }
}
