// Read metadata directly from Windows directory listings. No file contents are
// opened. The caller owns the process so a blocked network request can be stopped.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class LibraryIndex {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Entry {
        public uint Flags;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint High, Low, Reserved0, Reserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=14)] public string ShortName;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr FindFirstFileExW(string path, int level, out Entry data, int search, IntPtr filter, uint flags);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool FindNextFileW(IntPtr handle, out Entry data);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool FindClose(IntPtr handle);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFileAttributesW(string path);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern uint GetDriveTypeW(string root);
    static readonly IntPtr Invalid = new IntPtr(-1);
    static readonly HashSet<string> Excluded = new HashSet<string>(new[] {
        ".", "..", ".git", "$RECYCLE.BIN", "System Volume Information"
    }, StringComparer.OrdinalIgnoreCase);
    static long Millis(System.Runtime.InteropServices.ComTypes.FILETIME t) {
        long ticks = ((long)t.dwHighDateTime << 32) | (uint)t.dwLowDateTime;
        return ticks == 0 ? 0 : (ticks - 116444736000000000L) / 10000L;
    }
    sealed class Folder {
        public int Id, Parent;
        public string Path, Name;
    }
    static int Main(string[] args) {
        if (args.Length == 1 && args[0] == "--fixed-drives") {
            foreach (string drive in Environment.GetLogicalDrives()) {
                if (GetDriveTypeW(drive) == 3) Console.WriteLine(drive);
            }
            return 0;
        }
        if (args.Length == 2 && args[0] == "--network-volume") {
            if (args[1].Length != 3 || !Char.IsLetter(args[1][0]) || !args[1].EndsWith(":\\")) return 2;
            Console.WriteLine(GetDriveTypeW(args[1]) == 4 ? "remote" : "other");
            return 0;
        }
        if (args.Length != 2 || !System.IO.Path.IsPathRooted(args[0])) return 2;
        var extensions = new HashSet<string>(args[1].Split(','), StringComparer.OrdinalIgnoreCase);
        string root = args[0];
        if (!root.StartsWith(@"\\?\")) {
            root = root.StartsWith(@"\\") ? @"\\?\UNC\" + root.Substring(2) : @"\\?\" + root;
        }
        var queue = new Queue<Folder>();
        queue.Enqueue(new Folder { Id=0, Parent=-1, Path=root, Name="" });
        int nextId = 1;
        try {
            using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 32768)) {
                while (queue.Count > 0) {
                    var dir = queue.Dequeue();
                    // Re-check the directory before descending. Never follow a
                    // directory junction, symbolic link or other reparse point.
                    uint flags = GetFileAttributesW(dir.Path);
                    if (flags == 0xffffffff || (flags & 0x410) != 0x10) {
                        int err = flags == 0xffffffff ? Marshal.GetLastWin32Error() : 267;
                        // GetFileAttributes may reject a share root even though
                        // enumerating its children is permitted.
                        bool share = dir.Id == 0 && dir.Path.StartsWith(@"\\?\UNC\") &&
                            dir.Path.Substring(8).TrimEnd('\\').Split('\\').Length == 2;
                        if (!share || flags != 0xffffffff) {
                            output.WriteLine("E\t" + dir.Parent + "\t" + err + "\t" + dir.Name);
                            continue;
                        }
                    }
                    string prefix = dir.Path.TrimEnd('\\') + "\\";
                    Entry e;
                    IntPtr handle = FindFirstFileExW(prefix + "*", 1, out e, 0, IntPtr.Zero, 2);
                    if (handle == Invalid && Marshal.GetLastWin32Error() == 87)
                        handle = FindFirstFileExW(prefix + "*", 0, out e, 0, IntPtr.Zero, 0);
                    if (handle == Invalid) {
                        int err = Marshal.GetLastWin32Error();
                        if (err != 2) {
                            output.WriteLine("E\t" + dir.Parent + "\t" + err + "\t" + dir.Name);
                            continue;
                        }
                    }
                    try {
                        output.WriteLine("D\t" + dir.Id + "\t" + dir.Parent + "\t" + dir.Name);
                        if (handle == Invalid) continue; // empty folder
                        do {
                            string name = e.Name;
                            if ((e.Flags & 0x400) != 0 || Excluded.Contains(name) ||
                                name.IndexOfAny(InvalidChars) >= 0) continue;
                            if ((e.Flags & 0x10) != 0) {
                                queue.Enqueue(new Folder { Id=nextId++, Parent=dir.Id, Path=prefix+name, Name=name });
                                continue;
                            }
                            int dot = name.LastIndexOf('.');
                            if (!extensions.Contains("*") && (dot <= 0 || name.StartsWith("._") || !extensions.Contains(name.Substring(dot+1)))) continue;
                            long length = ((long)e.High << 32) | e.Low;
                            output.WriteLine("F\t" + dir.Id + "\t" + length + "\t" +
                                Millis(e.Write) + "\t" + Millis(e.Creation) + "\t" + name);
                        } while (FindNextFileW(handle, out e));
                        int code = Marshal.GetLastWin32Error();
                        if (code != 18) output.WriteLine("E\t" + dir.Id + "\t" + code + "\t");
                    } finally {
                        if (handle != Invalid) FindClose(handle);
                    }
                    if (dir.Id == 0 || dir.Id % 16 == 0) output.Flush();
                }
                output.WriteLine("Z");
            }
            return 0;
        } catch (IOException) { return 3; }
    }
    static readonly char[] InvalidChars = new [] {'/', '\\', ':', '\t', '\n', '\r'};
}
