// Draws the app icon: a rainbow hue disc with a white eyedropper droplet.
import Cocoa
let size = 1024.0
let img = NSImage(size: NSSize(width: size, height: size))
img.lockFocus()
let inset = 100.0, r = 185.0
let bg = NSBezierPath(roundedRect: NSRect(x: inset, y: inset, width: size - 2*inset, height: size - 2*inset), xRadius: r, yRadius: r)
NSColor.white.setFill(); bg.fill()
let ctx = NSGraphicsContext.current!.cgContext
// conic hue ring
let c = CGPoint(x: size/2, y: size/2), outer = 300.0
for i in 0..<360 {
    let a0 = Double(i) * .pi / 180, a1 = Double(i + 2) * .pi / 180
    let p = NSBezierPath(); p.move(to: c)
    p.appendArc(withCenter: c, radius: outer, startAngle: CGFloat(a0 * 180 / .pi), endAngle: CGFloat(a1 * 180 / .pi))
    p.close()
    NSColor(hue: CGFloat(i) / 360, saturation: 0.75, brightness: 0.95, alpha: 1).setFill(); p.fill()
}
// white center fade
let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [NSColor.white.cgColor, NSColor.white.withAlphaComponent(0).cgColor] as CFArray, locations: [0, 1])!
ctx.drawRadialGradient(grad, startCenter: c, startRadius: 0, endCenter: c, endRadius: outer, options: [])
// droplet
let d = 120.0
NSColor(white: 0, alpha: 0.18).setFill()
NSBezierPath(ovalIn: NSRect(x: c.x - d/2 - 8, y: c.y - d/2 - 14, width: d + 16, height: d + 16)).fill()
NSColor.white.setFill()
NSBezierPath(ovalIn: NSRect(x: c.x - d/2 - 10, y: c.y - d/2 - 10, width: d + 20, height: d + 20)).fill()
NSColor(red: 0.08, green: 0.14, blue: 0.38, alpha: 1).setFill()
NSBezierPath(ovalIn: NSRect(x: c.x - d/2, y: c.y - d/2, width: d, height: d)).fill()
img.unlockFocus()
let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
