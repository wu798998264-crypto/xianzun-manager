// The system pasteboard receives real file URLs. Image representations share
// the same item, so Finder and editors can choose their preferred format.
import AppKit
import Foundation
import ImageIO

let maxBytes = 64 * 1024 * 1024
let args = Array(CommandLine.arguments.dropFirst())
func output(_ value: String, code: Int32 = 0) -> Never {
    FileHandle.standardOutput.write(Data(value.utf8))
    exit(code)
}
func readInput(_ limit: Int) -> Data {
    let bytes = FileHandle.standardInput.readData(ofLength: limit + 1)
    if bytes.count > limit { output("many", code: 1) }
    return bytes
}
func batch() -> [String] {
    guard let text = String(data: readInput(8000000), encoding: .utf8), text.utf16.count <= 2000000
    else { output("many", code: 1) }
    let names = text.components(separatedBy: "\0")
    if names.count > 4096 { output("many", code: 1) }
    if names.isEmpty || Set(names).count != names.count { output("missing", code: 1) }
    return names
}
func urls(_ board: NSPasteboard) -> [String] {
    let items = board.pasteboardItems ?? []
    if items.count > 4096 { output("many", code: 1) }
    let names = items.compactMap { item -> String? in
        guard let value = item.string(forType: .fileURL), let url = URL(string: value),
              url.isFileURL, url.host == nil || url.host == "" || url.host == "localhost" else { return nil }
        return url.path
    }
    if names.reduce(0, { $0 + $1.utf16.count }) > 2000000 { output("many", code: 1) }
    return names
}
func addImage(_ item: NSPasteboardItem, _ url: URL, _ mode: String) -> Bool {
    if mode == "none" { return false }
    let source: CGImageSource?
    if mode == "png" {
        source = CGImageSourceCreateWithData(readInput(maxBytes) as CFData, nil)
    } else {
        guard let attrs = try? url.resourceValues(forKeys: [.fileSizeKey]),
              let size = attrs.fileSize, size <= maxBytes else { return false }
        source = CGImageSourceCreateWithURL(url as CFURL, nil)
    }
    guard let ref = source,
          let attrs = CGImageSourceCopyPropertiesAtIndex(ref, 0, nil) as? [CFString:Any],
          let w = attrs[kCGImagePropertyPixelWidth] as? Int, let h = attrs[kCGImagePropertyPixelHeight] as? Int,
          w > 0, h > 0, w <= 21000000 / h,
          let image = CGImageSourceCreateImageAtIndex(ref, 0, nil) else { return false }
    let rep = NSBitmapImageRep(cgImage: image)
    guard let png = rep.representation(using: .png, properties: [:]), png.count <= maxBytes else { return false }
    let ok = item.setData(png, forType: .png)
    if let tiff = rep.tiffRepresentation, tiff.count <= maxBytes { item.setData(tiff, forType: .tiff) }
    return ok
}

if args == ["read"] { output(urls(.general).joined(separator: "\0")) }
let fixture = args == ["--fixture-batch"]
let single = args.count == 3 && args.first == "copy"
guard fixture || single || args == ["copy-many"] else { output("failed", code: 1) }
let names = single ? [args[1]] : batch()
var image = false
var items = [NSPasteboardItem]()
for file in names {
    let url = URL(fileURLWithPath: file)
    guard file.hasPrefix("/"), file.utf16.count <= 32767,
          let props = try? url.resourceValues(forKeys: [.isRegularFileKey,.isSymbolicLinkKey]),
          props.isRegularFile == true, props.isSymbolicLink != true else { output("missing", code: 1) }
    let item = NSPasteboardItem()
    guard item.setString(url.absoluteString, forType: .fileURL) else { output("failed", code: 1) }
    if single { image = addImage(item,url,args[2]) }
    items.append(item)
}
let board = fixture ? NSPasteboard.withUniqueName() : NSPasteboard.general
board.clearContents()
guard board.writeObjects(items) else { output("busy", code: 1) }
if fixture {
    let actual = urls(board)
    board.releaseGlobally()
    guard names == actual else { output("failed", code: 1) }
    output("verified")
}
output(single ? (image ? "image" : "file") : "files")
