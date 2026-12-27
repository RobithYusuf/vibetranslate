// The macOS side of the smoke test: a text editor, a keyboard, a clipboard and a camera.
import AppKit
import AVFoundation

let a = CommandLine.arguments
let board = NSPasteboard.general

final class Editor: NSObject, NSApplicationDelegate, NSTextViewDelegate, NSWindowDelegate {
  let file = a[2], text = a[3]
  let win = NSWindow(contentRect: NSRect(x: 60, y: 120, width: 640, height: 260), styleMask: [.titled, .closable], backing: .buffered, defer: false)
  let view = NSTextView(frame: NSRect(x: 0, y: 40, width: 640, height: 220))
  // Another place in the same window, and another page that takes the text off the screen.
  let search = NSTextField(frame: NSRect(x: 0, y: 0, width: 640, height: 32))
  let button = NSButton(title: "Page", target: nil, action: nil)
  var page: NSView?
  func save() { try? view.string.write(toFile: file, atomically: true, encoding: .utf8) }
  func applicationDidFinishLaunching(_ n: Notification) {
    let page = NSView(frame: NSRect(x: 0, y: 0, width: 640, height: 260))
    page.addSubview(view); page.addSubview(search); self.page = page
    win.title = "Smoke editor"; win.contentView = page; win.delegate = self
    DistributedNotificationCenter.default().addObserver(forName: .init("smoke.go"), object: nil, queue: .main) { [self] n in
      switch n.object as? String {
      case "search": NSApp.activate(ignoringOtherApps: true); win.makeKeyAndOrderFront(nil); win.makeFirstResponder(search)
      case "page":
        view.removeFromSuperview(); search.removeFromSuperview(); page.addSubview(button)
        NSApp.activate(ignoringOtherApps: true); win.makeKeyAndOrderFront(nil); win.makeFirstResponder(nil)
      case "text":
        button.removeFromSuperview(); page.addSubview(view); page.addSubview(search)
        NSApp.activate(ignoringOtherApps: true); win.makeKeyAndOrderFront(nil); win.makeFirstResponder(view)
      case "name": editName()
      case "named": closeName()
      default: break
      }
      try? "\(n.object as? String ?? "") \(search.stringValue)".write(toFile: file + ".place", atomically: true, encoding: .utf8)
    }
    view.font = .systemFont(ofSize: 22); view.delegate = self; view.string = text
    win.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    win.makeFirstResponder(view); view.selectAll(nil); save()
    // An app in full screen, for fullscreen.mjs.
    if ProcessInfo.processInfo.environment["SMOKE_FULL"] != nil {
      win.styleMask.insert(.resizable); win.collectionBehavior = .fullScreenPrimary
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [self] in win.toggleFullScreen(nil) }
    }
  }
  func textDidChange(_ n: Notification) { save() }
  /// The name of a tab: a field that is there only while it has the keyboard, and closes without it.
  var name: NSTextField?
  func editName() {
    let field = NSTextField(frame: NSRect(x: 20, y: 120, width: 400, height: 32))
    field.stringValue = "old name"; name = field; page?.addSubview(field)
    NSApp.activate(ignoringOtherApps: true); win.makeKeyAndOrderFront(nil); win.makeFirstResponder(field); field.selectText(nil)
  }
  func closeName() {
    guard let field = name else { return }
    try? field.stringValue.write(toFile: file + ".name", atomically: true, encoding: .utf8)
    name = nil; field.removeFromSuperview(); win.makeFirstResponder(view)
  }
  func windowDidResignKey(_ n: Notification) {
    closeName()
    // Who took it, a moment later, when the system has settled on somebody.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [file] in
      let front = NSWorkspace.shared.frontmostApplication?.localizedName ?? "nobody"
      try? "lost to \(front)".write(toFile: file + ".blur", atomically: true, encoding: .utf8)
    }
  }
}

/// A stand-in for Orca: pages that also open by themselves, ⌘⌥← and ⌘⌥→ between them, and files
/// from which its command line tool (written by smoke.mjs) answers. "general" is a bot's chat; the
/// two others are terminals in projects of their own.
final class Pages: NSObject, NSApplicationDelegate, NSTextViewDelegate {
  let dir = a[2]
  let win = NSWindow(contentRect: NSRect(x: 60, y: 120, width: 640, height: 260), styleMask: [.titled, .closable], backing: .buffered, defer: false)
  let views = Dictionary(uniqueKeysWithValues: ["general", "session", "other"].map { ($0, NSTextView(frame: NSRect(x: 0, y: 0, width: 640, height: 260))) })
  var visited = ["general"], at = 0
  func write(_ s: String, _ name: String) { try? s.write(toFile: "\(dir)/\(name)", atomically: true, encoding: .utf8) }
  func show() {
    let page = visited[at], view = views[page]!
    win.title = "Orca: \(page)"; win.contentView = view; win.makeFirstResponder(view)
    let bot = page == "general"
    write(#"{"ok":true,"result":{"worktrees":[{"worktreeId":"\#(bot ? "folder:" : "")\#(page)","isActive":true}]}}"#, "ps")
    let pane = #"{"type":"terminal","leafId":"a","handle":"\#(page)","connected":true}"#
    let root = #"{"type":"group","activeTabId":"t","tabs":[{"tabId":"t","activeLeafId":"a","panes":\#(pane)}]}"#
    write(#"{"ok":true,"result":{"visualLayouts":[\#(bot ? "" : #"{"worktreeId":"\#(page)","root":\#(root)}"#)]}}"#, "list")
    write(page, "page")
  }
  func applicationDidFinishLaunching(_ n: Notification) {
    views.values.forEach { $0.font = .systemFont(ofSize: 22); $0.delegate = self }
    DistributedNotificationCenter.default().addObserver(forName: .init("smoke.orca"), object: nil, queue: .main) { [self] n in
      let page = n.object as? String ?? ""
      if page == "forget" { visited = [visited[at]]; at = 0; return }
      if page != visited[at] { visited = Array(visited[...at]) + [page]; at += 1; show() }
    }
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [self] e in
      guard e.modifierFlags.contains([.command, .option]), [123, 124].contains(e.keyCode) else { return e }
      let to = at + (e.keyCode == 123 ? -1 : 1)
      if visited.indices.contains(to) { at = to; show() }
      return nil
    }
    show(); win.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
  }
  func textDidChange(_ n: Notification) { views.forEach { write($1.string, "\($0).txt") } }
}

/// A film with a subtitle of its own: black, a menu at the top as a page has it, and low in the middle a
/// line that is there when its sentence begins. "3.5 Hello.|4 Good morning.": each for so many seconds,
/// and whose turn it is tells the clock on the wall, as in the app (subtitles.rs, VT_FAKE_SUBTITLES).
/// It plays, or it would not be a player: silence, for these Macs have no ears either.
final class Player: NSObject, NSApplicationDelegate {
  let lines = a[2].split(separator: "|").map { l -> (Double, String) in
    let both = l.split(separator: " ", maxSplits: 1)
    return (Double(both[0])!, both.count > 1 ? String(both[1]) : "")
  }
  let win = NSWindow(contentRect: NSRect(x: 60, y: 120, width: 960, height: 540), styleMask: [.titled, .closable], backing: .buffered, defer: false)
  let shown = NSTextField(wrappingLabelWithString: ""), menu = NSTextField(labelWithString: "Home     Films     Series     My list     Sign in")
  let sound = AVAudioEngine()
  var last = -1
  func applicationDidFinishLaunching(_ n: Notification) {
    let page = NSView(frame: NSRect(x: 0, y: 0, width: 960, height: 540))
    page.wantsLayer = true; page.layer!.backgroundColor = NSColor.black.cgColor
    menu.frame = NSRect(x: 20, y: 500, width: 900, height: 24); menu.textColor = .lightGray; menu.font = .systemFont(ofSize: 15)
    shown.frame = NSRect(x: 60, y: 40, width: 840, height: 80); shown.textColor = .white; shown.font = .boldSystemFont(ofSize: 28); shown.alignment = .center
    page.addSubview(menu); page.addSubview(shown)
    win.title = "Smoke film"; win.contentView = page; win.orderFrontRegardless()
    let silence = AVAudioSourceNode { _, _, _, all in
      for b in UnsafeMutableAudioBufferListPointer(all) { memset(b.mData, 0, Int(b.mDataByteSize)) }
      return noErr
    }
    sound.attach(silence); sound.connect(silence, to: sound.mainMixerNode, format: nil)
    do { try sound.start() } catch { print("0 no sound: \(error.localizedDescription)") }
    Timer.scheduledTimer(withTimeInterval: 0.03, repeats: true) { [self] _ in
      let now = Date().timeIntervalSince1970
      var t = now.truncatingRemainder(dividingBy: lines.reduce(0) { $0 + $1.0 }), i = 0
      while i < lines.count - 1, t >= lines[i].0 { t -= lines[i].0; i += 1 }
      // A moment of nothing between two of them.
      shown.stringValue = t < lines[i].0 - 0.2 ? lines[i].1 : ""
      if i != last { last = i; print("\(Int(now * 1000)) \(lines[i].1)"); fflush(stdout) }
    }
  }
}

/// What a screen reader finds in the windows of a program: its parts of this kind, with their names. A
/// page has none until somebody asks for them the first time. `small`: not in its main window, which is
/// the only one with a title.
func parts(of program: String, _ kind: String, small: Bool = false) -> [(AXUIElement, String)] {
  let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  let pids = Set(all.filter { ($0[kCGWindowOwnerName as String] as? String)?.lowercased() == program.lowercased() }.compactMap { $0[kCGWindowOwnerPID as String] as? pid_t })
  var found: [(AXUIElement, String)] = []
  func ask(_ e: AXUIElement, _ name: String) -> CFTypeRef? { var v: CFTypeRef?; return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil }
  func look(_ e: AXUIElement, _ depth: Int) {
    let role = ask(e, kAXRoleAttribute) as? String ?? ""
    if role == kind {
      let names = [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute].compactMap { ask(e, $0) as? String }
      found.append((e, names.first { !$0.isEmpty } ?? ""))
    }
    if depth < 40, role != kAXMenuBarRole { for c in ask(e, kAXChildrenAttribute) as? [AXUIElement] ?? [] { look(c, depth + 1) } }
  }
  for pid in pids {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 3)
    let windows = ask(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
    for w in windows.isEmpty && !small ? [app] : windows where !small || (ask(w, kAXTitleAttribute) as? String ?? "").isEmpty { look(w, 0) }
  }
  return found
}

/// The Edit menu: the app copies through it before it falls back to the keyboard.
func menu() -> NSMenu {
  let bar = NSMenu(), app = NSMenuItem(), edit = NSMenuItem()
  app.submenu = NSMenu(); app.submenu!.addItem(withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
  let e = NSMenu(title: "Edit")
  e.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
  e.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
  e.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
  edit.submenu = e; bar.addItem(app); bar.addItem(edit)
  return bar
}

let codes: [String: CGKeyCode] = ["a": 0, "u": 32, "t": 17, "v": 9, "r": 15, "p": 35, "o": 31, "w": 13, "l": 37, "end": 119, "esc": 53, "enter": 36, "back": 51]
let mods: [String: (CGKeyCode, CGEventFlags)] = ["cmd": (55, .maskCommand), "alt": (58, .maskAlternate), "shift": (56, .maskShift), "ctrl": (59, .maskControl)]

switch a[1] {
case "edit":
  let app = NSApplication.shared, d = Editor()
  app.setActivationPolicy(.regular); app.mainMenu = menu(); app.delegate = d; app.run()
case "orca":
  let app = NSApplication.shared, d = Pages()
  app.setActivationPolicy(.regular); app.mainMenu = menu(); app.delegate = d; app.run()
// player <lines>: started from an app of its own (shown.mjs), for the app under test knows only those.
case "player":
  let app = NSApplication.shared, d = Player()
  app.setActivationPolicy(.regular); app.delegate = d; app.run()
// texts <program>, press <name> <program> [the how manieth]: as in tool.cs, but the name whole.
case "texts": print(parts(of: a[2], kAXStaticTextRole, small: true).map(\.1).joined(separator: " | "), terminator: "")
case "press":
  var seen: [String] = []
  for _ in 0..<20 {
    let all = parts(of: a[3], kAXButtonRole) + parts(of: a[3], kAXRadioButtonRole), those = all.filter { $0.1 == a[2] }, nth = a.count > 4 ? Int(a[4])! : 1
    if those.count >= nth { let b = those[nth - 1]; print(AXUIElementPerformAction(b.0, kAXPressAction as CFString) == .success ? "pressed" : "cannot be pressed", terminator: ""); exit(0) }
    seen = all.map(\.1); usleep(400_000)
  }
  print("not there, but: \(seen.joined(separator: "|"))", terminator: ""); exit(1)
case "orca-go": DistributedNotificationCenter.default().postNotificationName(.init("smoke.orca"), object: a[2], userInfo: nil, deliverImmediately: true)
case "keys":
  var flags: CGEventFlags = []
  var down: [CGKeyCode] = []
  func press(_ k: CGKeyCode, _ on: Bool) {
    let e = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: k, keyDown: on)!
    e.flags = flags; e.post(tap: .cghidEventTap); usleep(25_000)
  }
  for k in a[2].split(separator: "+").map(String.init) {
    if let (code, flag) = mods[k] { flags.insert(flag); press(code, true); down.append(code) } else { press(codes[k]!, true); press(codes[k]!, false) }
  }
  flags = []
  for k in down.reversed() { press(k, false) }
case "type":
  for c in a[2] {
    for down in [true, false] {
      let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)!
      e.flags = []; e.keyboardSetUnicodeString(stringLength: c.utf16.count, unicodeString: Array(c.utf16)); e.post(tap: .cghidEventTap); usleep(20_000)
    }
  }
// find <text>: where the last such text stands in the Terminal app, "x y" of its middle.
case "find":
  guard let term = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.Terminal").first else { exit(1) }
  func ask(_ e: AXUIElement, _ name: String) -> CFTypeRef? { var v: CFTypeRef?; return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil }
  guard let field = ask(AXUIElementCreateApplication(term.processIdentifier), kAXFocusedUIElementAttribute) else { exit(1) }
  let area = field as! AXUIElement
  guard let all = ask(area, kAXValueAttribute) as? String else { exit(1) }
  let r = (all as NSString).range(of: a[2], options: .backwards)
  if r.location == NSNotFound { exit(1) }
  var range = CFRange(location: r.location, length: r.length), box = CGRect.zero, v: CFTypeRef?
  AXUIElementCopyParameterizedAttributeValue(area, kAXBoundsForRangeParameterizedAttribute as CFString, AXValueCreate(.cfRange, &range)!, &v)
  if let v { AXValueGetValue(v as! AXValue, .cgRect, &box) }
  if box.width > 0 { print("\(Int(box.midX)) \(Int(box.midY))") }
case "clip": board.clearContents(); board.setString(a[2], forType: .string)
case "getclip": print(board.string(forType: .string) ?? "", terminator: "")
case "kinds": print((board.types ?? []).map(\.rawValue).joined(separator: " "))
case "go": DistributedNotificationCenter.default().postNotificationName(.init("smoke.go"), object: a[2], userInfo: nil, deliverImmediately: true)
// From one place to another with the button held; y counts from the bottom, as for the editor
// ("pull": from the top, as for the windows). The last number: how many ms the mouse rests before.
case "drag", "pull":
  let n = a[2...5].map { Double($0)! }, h = Double(CGDisplayBounds(CGMainDisplayID()).height)
  func mouse(_ t: CGEventType, _ f: Double) {
    let y = n[1] + (n[3] - n[1]) * f
    let p = CGPoint(x: n[0] + (n[2] - n[0]) * f, y: a[1] == "pull" ? y : h - y)
    CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap); usleep(30_000)
  }
  mouse(.mouseMoved, 0); usleep(a.count > 6 ? UInt32(a[6])! * 1000 : 200_000); mouse(.leftMouseDown, 0)
  for i in 1...12 { mouse(.leftMouseDragged, Double(i) / 12) }
  usleep(200_000); mouse(.leftMouseUp, 1)
// The app's window that is about this wide: "x y width height", from the top left of the screen.
case "window":
  let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  for w in all where (w[kCGWindowOwnerName as String] as? String)?.lowercased() == "vibetranslate" {
    guard let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { continue }
    if abs(r.width - Double(a[2])!) < 4 { print("\(Int(r.minX)) \(Int(r.minY)) \(Int(r.width)) \(Int(r.height))"); break }
  }
// What is on the screen now, the front first: "program|level|x y width height" for each window.
case "screen":
  let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  for w in all {
    guard let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { continue }
    print("\(w[kCGWindowOwnerName as String] as? String ?? "")|\(w[kCGWindowLayer as String] as? Int ?? 0)|\(Int(r.minX)) \(Int(r.minY)) \(Int(r.width)) \(Int(r.height))")
  }
case "click":
  let p = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
  for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap); usleep(120_000)
  }
case "doubleclick":
  let p = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap); usleep(120_000)
  for n in 1...2 {
    for t in [CGEventType.leftMouseDown, .leftMouseUp] {
      let e = CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!
      e.setIntegerValueField(.mouseEventClickState, value: Int64(n)); e.post(tap: .cghidEventTap); usleep(40_000)
    }
  }
case "size": print(Int(CGDisplayBounds(CGMainDisplayID()).width / 2))
case "point":
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: Double(a[2])!, y: Double(a[3])!), mouseButton: .left)!.post(tap: .cghidEventTap); usleep(120_000)
// probe <x> <y>: does a click there reach a window of ours, or does something above take it?
case "probe":
  final class Spot: NSView {
    var hit = false
    override func mouseDown(with event: NSEvent) { hit = true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  }
  let p = CGPoint(x: Double(a[2])!, y: Double(a[3])!), spot = Spot()
  NSApplication.shared.setActivationPolicy(.accessory)
  let panel = NSPanel(contentRect: NSRect(x: p.x - 20, y: CGDisplayBounds(CGMainDisplayID()).height - p.y - 6, width: 40, height: 12), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  panel.level = .statusBar // over the menu bar, under the notch
  panel.backgroundColor = .systemPink
  panel.contentView = spot
  panel.orderFrontRegardless()
  DispatchQueue.global().asyncAfter(deadline: .now() + 0.6) {
    for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
      CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap); usleep(120_000)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { print(spot.hit ? "yes" : "no"); exit(0) }
  }
  NSApplication.shared.run()
// Which pointer is on the screen: "open" (a hand that can take something), "hand", "arrow" or "other".
case "cursor":
  _ = NSApplication.shared
  let now = NSCursor.currentSystem
  let known: [(String, NSCursor)] = [("open", .openHand), ("hand", .pointingHand), ("arrow", .arrow)]
  print(known.first { $0.1.hotSpot == now?.hotSpot && $0.1.image.size == now?.image.size }?.0 ?? "other \(now.map { "\($0.image.size) \($0.hotSpot)" } ?? "none")")
case "trusted": print(AXIsProcessTrusted())
default: exit(2)
}
