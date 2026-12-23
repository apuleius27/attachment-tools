import ApplicationServices
import AppKit
import CoreGraphics
let args = CommandLine.arguments
let pb = NSPasteboard.general
let access = CGPreflightPostEventAccess()
// Activate only the client started with the disposable test profile.
let mailPID = ProcessInfo.processInfo.environment["MAIL_PID"].flatMap { Int32($0) }
let mailApp = mailPID.flatMap { NSRunningApplication(processIdentifier: $0) }
switch args[1] {
case "info":
 print("Focused app:", NSWorkspace.shared.frontmostApplication?.localizedName ?? "none")
 print("Can post input:",access,"screen:",CGDisplayBounds(CGMainDisplayID()))
 print("Finder running:",!NSRunningApplication.runningApplications(withBundleIdentifier:"com.apple.finder").isEmpty)
case "clear": pb.clearContents()
case "seed":
 pb.clearContents()
 guard pb.writeObjects([NSURL(fileURLWithPath: args[2])]) else {exit(1)}
case "replace":
 pb.clearContents()
 guard pb.setString("newer text", forType: .string) else {exit(1)}
case "read-text": print(pb.string(forType: .string) ?? "")
case "rightclick":
 guard access else {exit(1)}
 guard let mail = mailApp else { exit(1) }
 if !mail.isActive {
   mail.activate(options: [])
   usleep(300000)
 }
 let point = CGPoint(x:Double(args[2])!,y:Double(args[3])!)
 for action in [CGEventType.mouseMoved, .rightMouseDown, .rightMouseUp] {
   CGEvent(mouseEventSource:nil, mouseType:action, mouseCursorPosition:point, mouseButton:.right)?.post(tap:.cghidEventTap)
   usleep(60000)
 }
case "decline":
 // Decline optional access prompts only on the disposable hosted desktop.
 guard let app = NSWorkspace.shared.frontmostApplication,
       app.localizedName == "UserNotificationCenter", AXIsProcessTrusted() else { break }
 func decline(_ node: AXUIElement, _ depth: Int) -> Bool {
   guard depth < 14 else { return false }
   func attribute(_ name: String) -> CFTypeRef? {
     var value: CFTypeRef?
     AXUIElementCopyAttributeValue(node, name as CFString, &value)
     return value
   }
   if attribute("AXRole") as? String == "AXButton", let title = attribute("AXTitle") as? String {
     print("Prompt option:", title)
     if ["Don’t Allow", "Don't Allow", "Not Now", "Deny"].contains(title) {
       return AXUIElementPerformAction(node, kAXPressAction as CFString) == .success
     }
   }
   for child in attribute("AXChildren") as? [AXUIElement] ?? [] {
     if decline(child, depth + 1) { return true }
   }
   return false
 }
 print("Declined:", decline(AXUIElementCreateApplication(app.processIdentifier), 0))
case "finder-copy", "finder-paste":
 guard access, NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.finder"
 else {print("Finder is not active");exit(1)}
 let keys: [CGKeyCode] = args[1] == "finder-copy" ? [0,8] : [9]
 for code in keys {
   for down in [true,false] {
     let event = CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:down)!
     event.flags = .maskCommand
     event.post(tap:.cghidEventTap)
     usleep(45000)
   }
   usleep(170000)
 }
case "return-to-mail":
 guard access, NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.finder" else {break}
 // Return to the exact previous window using Command+Tab.
 for (code, down) in [(55, true), (48, true), (48, false), (55, false)] {
   let event = CGEvent(keyboardEventSource:nil,virtualKey:CGKeyCode(code),keyDown:down)!
   event.flags = code == 55 && !down ? [] : .maskCommand
   event.post(tap:.cghidEventTap)
   usleep(65000)
 }
case "urls":
 for item in pb.pasteboardItems ?? [] {
   print(item.string(forType:.fileURL) ?? "No file URL")
 }
case "read":
 for case let url as URL in pb.readObjects(forClasses:[NSURL.self],options:[.urlReadingFileURLsOnly:true]) ?? [] {
   if let data=try? Data(contentsOf:url) { print(url.lastPathComponent,data.base64EncodedString()) }
 }
case "c","v":
 guard access else {print("Input unavailable");exit(0)}
 guard let mail = mailApp else { exit(1) }
 if !mail.isActive {
   mail.activate(options: [])
   usleep(300000)
 }
 if args.count == 4 {
   let point = CGPoint(x:Double(args[2])!,y:Double(args[3])!)
   for action in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
     CGEvent(mouseEventSource:nil, mouseType:action, mouseCursorPosition:point, mouseButton:.left)?.post(tap:.cghidEventTap)
     usleep(60000)
   }
   RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
 }
 if let front = NSWorkspace.shared.frontmostApplication {
   let ax = AXUIElementCreateApplication(front.processIdentifier)
   var window: CFTypeRef?
   if AXUIElementCopyAttributeValue(ax, kAXFocusedWindowAttribute as CFString, &window) == .success {
     var title: CFTypeRef?
     AXUIElementCopyAttributeValue(window as! AXUIElement, kAXTitleAttribute as CFString, &title)
     print("Window:", title as? String ?? "none")
   }
 }
 print("Key target:", NSWorkspace.shared.frontmostApplication?.localizedName ?? "none")
 guard let pid = mailPID, NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { exit(1) }
 for down in [true,false] {
  let e=CGEvent(keyboardEventSource:nil,virtualKey:args[1]=="c" ? 8:9,keyDown:down)!
  e.flags = .maskCommand
  e.post(tap:.cghidEventTap)
  usleep(45000)
 }
case "drag":
 guard access else {print("Drag unavailable");exit(0)}
 let a=CGPoint(x:Double(args[2])!,y:Double(args[3])!)
 let b=CGPoint(x:Double(args[4])!,y:Double(args[5])!)
 func send(_ type:CGEventType,_ point:CGPoint){
   CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:point,mouseButton:.left)?.post(tap:.cghidEventTap)
 }
 send(.mouseMoved,a);usleep(150000);send(.leftMouseDown,a);usleep(350000)
 for i in 1...25 {
  let t=CGFloat(i)/25
  send(.leftMouseDragged,CGPoint(x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t))
  usleep(35000)
 }
 usleep(200000);send(.leftMouseUp,b)
default: exit(1)
}
