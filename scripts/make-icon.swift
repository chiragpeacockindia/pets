// Draws a simple paw-print app icon into an .iconset directory.
// Usage: swift scripts/make-icon.swift <AppIcon.iconset>

import AppKit

guard CommandLine.arguments.count >= 2 else {
    fputs("usage: make-icon.swift <output.iconset>\n", stderr)
    exit(1)
}

let outDir = URL(fileURLWithPath: CommandLine.arguments[1])
try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

let variants: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]

func drawIcon(size: Int) -> Data? {
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: size,
        pixelsHigh: size,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else { return nil }

    NSGraphicsContext.saveGraphicsState()
    guard let g = NSGraphicsContext(bitmapImageRep: rep) else { return nil }
    NSGraphicsContext.current = g
    let ctx = g.cgContext
    let s = CGFloat(size)

    // Rounded-square background with a warm yellow gradient.
    let inset = s * 0.055
    let bgRect = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let radius = bgRect.width * 0.225
    let bgPath = CGPath(roundedRect: bgRect, cornerWidth: radius, cornerHeight: radius, transform: nil)
    ctx.addPath(bgPath)
    ctx.clip()

    let colors = [
        NSColor(calibratedRed: 1.0, green: 0.89, blue: 0.36, alpha: 1).cgColor,
        NSColor(calibratedRed: 1.0, green: 0.66, blue: 0.20, alpha: 1).cgColor,
    ] as CFArray
    if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
        ctx.drawLinearGradient(
            grad,
            start: CGPoint(x: s * 0.2, y: s),
            end: CGPoint(x: s * 0.85, y: 0),
            options: []
        )
    }

    // Soft top highlight.
    ctx.setFillColor(NSColor(calibratedWhite: 1.0, alpha: 0.20).cgColor)
    ctx.fillEllipse(in: CGRect(x: -s * 0.25, y: s * 0.62, width: s * 1.2, height: s * 0.6))

    // Paw print in dark brown.
    let brown = NSColor(calibratedRed: 0.23, green: 0.16, blue: 0.12, alpha: 1.0).cgColor
    ctx.setFillColor(brown)

    func blob(cx: CGFloat, cy: CGFloat, rx: CGFloat, ry: CGFloat) {
        // cy is measured from the top for easier placement.
        ctx.fillEllipse(in: CGRect(x: cx * s - rx * s, y: s - cy * s - ry * s, width: rx * 2 * s, height: ry * 2 * s))
    }

    // Main pad + its two lower lobes.
    blob(cx: 0.50, cy: 0.655, rx: 0.155, ry: 0.135)
    blob(cx: 0.365, cy: 0.61, rx: 0.095, ry: 0.09)
    blob(cx: 0.635, cy: 0.61, rx: 0.095, ry: 0.09)
    // Four toes.
    blob(cx: 0.255, cy: 0.445, rx: 0.077, ry: 0.10)
    blob(cx: 0.405, cy: 0.335, rx: 0.083, ry: 0.108)
    blob(cx: 0.595, cy: 0.335, rx: 0.083, ry: 0.108)
    blob(cx: 0.745, cy: 0.445, rx: 0.077, ry: 0.10)

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])
}

for (name, size) in variants {
    guard let data = drawIcon(size: size) else {
        fputs("failed to draw \(name)\n", stderr)
        exit(1)
    }
    try data.write(to: outDir.appendingPathComponent(name))
}
print("wrote \(variants.count) icon files to \(outDir.path)")
