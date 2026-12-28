// Ask Foundation for file metadata together with each directory listing.
// Output is a bounded stream of records. Component names use base64 because
// Finder supports names containing tabs, newlines, colons and backslashes.
import Foundation

if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--network-volume" {
    guard CommandLine.arguments[2].hasPrefix("/") else { exit(2) }
    let url = URL(fileURLWithPath: CommandLine.arguments[2])
    let values = try? url.resourceValues(forKeys: [.volumeIsLocalKey])
    print(values?.volumeIsLocal == false ? "remote" : "other")
    exit(0)
}

guard CommandLine.arguments.count == 3, CommandLine.arguments[1].hasPrefix("/") else { exit(2) }
let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let extensions = Set(CommandLine.arguments[2].components(separatedBy: ","))
let fm = FileManager.default
let keys: Set<URLResourceKey> = [.isDirectoryKey,.isRegularFileKey,.isSymbolicLinkKey,.isAliasFileKey,
    .fileSizeKey,.contentModificationDateKey,.creationDateKey,.isPackageKey]
let excluded = Set([".git",".trash",".trashes",".spotlight-v100",".fseventsd","$recycle.bin","system volume information"])
var folders: [(url: URL, parent: Int, name: String)] = [(root, -1, "")]
var buffer = Data()
func encoded(_ s: String) -> String { Data(s.utf8).base64EncodedString() }
func ms(_ d: Date?) -> Int64 { Int64((d?.timeIntervalSince1970 ?? 0) * 1000) }
func flush() {
    if !buffer.isEmpty { FileHandle.standardOutput.write(buffer); buffer.removeAll(keepingCapacity: true) }
}
func write(_ text: String) {
    buffer.append(contentsOf: text.utf8)
    buffer.append(10)
    if buffer.count >= 32768 { flush() }
}
func readFolder(_ id: Int) {
    let dir = folders[id]
    do {
        let values = try dir.url.resourceValues(forKeys: [.isDirectoryKey,.isSymbolicLinkKey,.isAliasFileKey])
        guard values.isDirectory == true, values.isSymbolicLink != true, values.isAliasFile != true else {
            write("e\t\(dir.parent)\t267\t\(encoded(dir.name))"); return
        }
        let entries = try fm.contentsOfDirectory(at: dir.url, includingPropertiesForKeys: Array(keys), options: [])
        write("d\t\(id)\t\(dir.parent)\t\(encoded(dir.name))")
        for file in entries {
            let name = file.lastPathComponent
            if excluded.contains(name.lowercased()) || (!extensions.contains("*") && name.hasPrefix("._")) { continue }
            do {
                let v = try file.resourceValues(forKeys: keys)
                if v.isSymbolicLink == true || v.isAliasFile == true { continue }
                if v.isDirectory == true {
                    if v.isPackage != true { folders.append((file, id, name)) }
                } else if v.isRegularFile == true && (extensions.contains("*") || extensions.contains(file.pathExtension.lowercased())) {
                    let size = v.fileSize ?? 0
                    write("f\t\(id)\t\(size)\t\(ms(v.contentModificationDate))\t\(ms(v.creationDate))\t\(encoded(name))")
                }
            } catch { write("e\t\(id)\t5\t\(encoded(name))") }
        }
    } catch {
        let code = (error as NSError).code == NSFileNoSuchFileError ? 3 : 5
        write("e\t\(dir.parent)\t\(code)\t\(encoded(dir.name))")
    }
}
var id = 0
while id < folders.count {
    autoreleasepool { readFolder(id) }
    if id % 16 == 0 { flush() }
    id += 1
}
write("Z")
flush()
