// Build with node tools/build-clipboard.cjs (Windows .NET Framework).
// This process owns the clipboard only for the brief duration of an explicit
// user copy operation. It never installs a listener or sends simulated input.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Media;
using System.Windows.Media.Imaging;

internal static class ClipboardBridge {
    const uint CF_HDROP = 15, CF_DIB = 8, CF_DIBV5 = 17;
    const int MaxPngBytes = 67108864;
    const long MaxPixels = 21000000;
    static readonly IntPtr MessageWindow = new IntPtr(-3);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateWindowExW(uint ex, string klass, string name, uint style,
        int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr arg);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern bool EmptyClipboard();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern uint RegisterClipboardFormatW(string format);
    [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr size);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr handle);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    static extern uint DragQueryFileW(IntPtr drop, uint index, StringBuilder text, uint max);

    static void Open(IntPtr hwnd) {
        for (int i = 0; i < 16; i++) {
            if (OpenClipboard(hwnd)) return;
            Thread.Sleep(Math.Min(20 + 8 * i, 85));
        }
        throw new IOException("busy");
    }
    static byte[] DropFiles(string[] paths) {
        // DROPFILES contains two DWORD flags. Its size is 20 in both x86 and x64.
        byte[] tail = Encoding.Unicode.GetBytes(String.Join("\0",paths)+"\0\0");
        byte[] bytes = new byte[20 + tail.Length];
        bytes[0] = 20; bytes[16] = 1;
        Buffer.BlockCopy(tail,0,bytes,20,tail.Length);
        return bytes;
    }
    static IntPtr Allocate(byte[] data) {
        IntPtr block = GlobalAlloc(0x42, new UIntPtr((uint)data.Length)); // MOVEABLE | ZEROINIT
        if(block==IntPtr.Zero) throw new OutOfMemoryException();
        IntPtr p = GlobalLock(block);
        if(p==IntPtr.Zero) { GlobalFree(block); throw new OutOfMemoryException(); }
        try { Marshal.Copy(data,0,p,data.Length); }
        finally { GlobalUnlock(block); }
        return block;
    }
    static void Set(uint fmt, ref IntPtr block) {
        if (fmt==0 || SetClipboardData(fmt,block)==IntPtr.Zero) throw new IOException("set");
        block=IntPtr.Zero; // the OS now owns this allocation
    }
    static bool Optional(uint fmt, byte[] data) {
        IntPtr block=IntPtr.Zero;
        try { block=Allocate(data);Set(fmt,ref block);return true; }
        catch { return false; }
        finally { if(block!=IntPtr.Zero) GlobalFree(block); }
    }
    static byte[] Header(int size,int width,int height,int stride,int bits) {
        byte[] data = new byte[checked(size + stride * height)];
        using (BinaryWriter bw=new BinaryWriter(new MemoryStream(data))) {
            bw.Write(size);bw.Write(width);bw.Write(size==124 ? -height : height);
            bw.Write((short)1);bw.Write((short)bits);bw.Write(size==124 ? 3 : 0);
            bw.Write(stride*height);bw.Write(3780);bw.Write(3780);bw.Write(0);bw.Write(0);
            if(size==124){
                bw.Write(0x00ff0000);bw.Write(0x0000ff00);bw.Write(0x000000ff);bw.Write(0xff000000u);
                bw.Write(0x73524742); // LCS_sRGB
                bw.BaseStream.Position=108;bw.Write(4); // LCS_GM_IMAGES
            }
        }
        return data;
    }
    sealed class ImagePayload { public byte[] png, v5, legacy; }
    static ImagePayload ConvertImage(BitmapSource source) {
        int width=source.PixelWidth,height=source.PixelHeight;
        if(width<1 || height<1 || (long)width*height>MaxPixels) return null;
        var bgra=new FormatConvertedBitmap(source, PixelFormats.Bgra32, null, 0);
        int stride=checked(width*4),stride24=checked((3*width+3)&~3);
        var payload=new ImagePayload();
        payload.v5=Header(124,width,height,stride,32);
        bgra.CopyPixels(payload.v5,stride,124);
        // PNG carries straight alpha. V5 and older 24-bit DIB readers get
        // explicitly masked BGRA or a white-matted, padded BGR image.
        var encoder=new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(bgra));
        using(var ms=new MemoryStream()) {
            encoder.Save(ms);
            if(ms.Length>MaxPngBytes) return null;
            payload.png=ms.ToArray();
        }
        payload.legacy=Header(40,width,height,stride24,24);
        for(int y=0;y<height;y++) {
            int src=124+y*stride,dst=40+(height-y-1)*stride24;
            for(int x=0;x<width;x++,src+=4,dst+=3) {
                int a=payload.v5[src+3];
                for(int c=0;c<3;c++) payload.legacy[dst+c]=(byte)((payload.v5[src+c]*a+255*(255-a)+127)/255);
            }
        }
        return payload;
    }
    static ImagePayload GetImage(string file, string mode) {
        if (mode=="none") return null;
        try {
            using(Stream stream=mode=="png"?(Stream)new MemoryStream():File.OpenRead(file)){
                if(mode=="png") {
                    using (var input=Console.OpenStandardInput()){
                        byte[] bytes=new byte[65536]; int len;
                        while((len=input.Read(bytes,0,bytes.Length))>0){
                            if(stream.Length+len>MaxPngBytes)return null;
                            stream.Write(bytes,0,len);
                        }
                    }
                    stream.Position=0;
                }
                if(stream.Length<8 || stream.Length>MaxPngBytes) return null;
                var decoder=BitmapDecoder.Create(stream,BitmapCreateOptions.PreservePixelFormat|BitmapCreateOptions.IgnoreColorProfile,BitmapCacheOption.OnDemand);
                return ConvertImage(decoder.Frames[0]);
            }
        } catch { return null; } // The original file is always the primary payload.
    }
    static bool Publish(string[] paths,ImagePayload image) {
        foreach(string file in paths) {
            if(!File.Exists(file) || (File.GetAttributes(file) & FileAttributes.ReparsePoint)!=0)
                throw new IOException("missing");
        }
        uint effect=RegisterClipboardFormatW("Preferred DropEffect");
        if(effect==0)throw new IOException("register");
        IntPtr window=CreateWindowExW(0,"STATIC","Zhiji photo clipboard",0,0,0,0,0,MessageWindow,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
        if(window==IntPtr.Zero)throw new IOException("window");
        IntPtr files=IntPtr.Zero,copy=IntPtr.Zero;
        try {
            // Allocate both essential payloads before replacing clipboard contents.
            files=Allocate(DropFiles(paths));
            copy=Allocate(BitConverter.GetBytes((uint)1));
            Open(window);
            try{
                if(!EmptyClipboard()) throw new IOException("empty");
                Set(CF_HDROP,ref files);Set(effect,ref copy);
                if(image==null)return false;
                bool png=Optional(RegisterClipboardFormatW("PNG"),image.png);
                bool alpha=Optional(CF_DIBV5,image.v5);
                bool bitmap=Optional(CF_DIB,image.legacy);
                return png || alpha || bitmap;
            }finally{CloseClipboard();}
        }finally{
            if(files!=IntPtr.Zero)GlobalFree(files);
            if(copy!=IntPtr.Zero)GlobalFree(copy);
            DestroyWindow(window);
        }
    }
    static string[] ReadBatch() {
        using(var input=Console.OpenStandardInput())
        using(var bytes=new MemoryStream()) {
            var chunk=new byte[16384];
            int n;
            while ((n=input.Read(chunk,0,chunk.Length))>0) {
                if(bytes.Length+n>8000000) throw new IOException("many");
                bytes.Write(chunk,0,n);
            }
            string text=new UTF8Encoding(false,true).GetString(bytes.ToArray());
            if(text.Length>2000000) throw new IOException("many");
            string[] paths=text.Split('\0');
            if(paths.Length>4096) throw new IOException("many");
            var unique=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(string p in paths) {
                if(String.IsNullOrEmpty(p) || p.Length>32767 || !Path.IsPathRooted(p) ||
                   !unique.Add(p) || !String.Equals(Path.GetFullPath(p),p,StringComparison.OrdinalIgnoreCase))
                    throw new IOException("missing");
            }
            return paths;
        }
    }
    static string[] ReadFiles() {
        var files=new List<string>();
        Open(IntPtr.Zero);
        try {
            IntPtr hDrop=GetClipboardData(CF_HDROP);
            if(hDrop!=IntPtr.Zero) {
                uint count=DragQueryFileW(hDrop,UInt32.MaxValue,null,0);
                if(count>4096)throw new IOException("many");
                int total=0;
                for(uint i=0;i<count;i++) {
                    uint n=DragQueryFileW(hDrop,i,null,0);
                    if(n==0 || n>32767)continue;
                    total+=(int)n;
                    if(total>2000000)throw new IOException("many");
                    var sb=new StringBuilder((int)n+1);
                    if(DragQueryFileW(hDrop,i,sb,n+1)==n) files.Add(sb.ToString());
                }
            }
        }finally{CloseClipboard();}
        return files.ToArray();
    }
    static void Write(string result) {
        byte[] data=Encoding.UTF8.GetBytes(result);
        using(var output=Console.OpenStandardOutput())output.Write(data,0,data.Length);
    }
    // Pure serialization diagnostic. Neither opens nor modifies the clipboard.
    static void Fixture() {
        var source=BitmapSource.Create(2,1,96,96,PixelFormats.Bgra32,null,new byte[]{10,20,30,255, 50,100,200,0},8);
        var img=ConvertImage(source);
        var drop=DropFiles(new string[]{@"C:\测试 空格\雪.png",@"D:\录音\片头.wav"});
        Write(Convert.ToBase64String(drop)+"\n"+Convert.ToBase64String(img.png)+"\n"+
            Convert.ToBase64String(img.v5)+"\n"+Convert.ToBase64String(img.legacy));
    }
    [STAThread]
    public static int Main(string[] args) {
        try {
            if(args.Length==1 && args[0]=="--fixture"){Fixture();return 0;}
            if(args.Length==1 && args[0]=="--fixture-batch"){
                Write(Convert.ToBase64String(DropFiles(ReadBatch())));return 0;
            }
            if(args.Length==1 && args[0]=="copy-many"){
                Publish(ReadBatch(),null);Write("files");return 0;
            }
            if(args.Length==1 && args[0]=="read"){Write(String.Join("\0",ReadFiles()));return 0;}
            if(args.Length==3 && args[0]=="copy" && (args[2]=="none"||args[2]=="auto"||args[2]=="png")) {
                string file=Path.GetFullPath(args[1]);
                if(!File.Exists(file))throw new IOException("missing");
                Write(Publish(new string[]{file},GetImage(file,args[2]))?"image":"file");
                return 0;
            }
            return 2;
        } catch(Exception ex) {
            Write(ex.Message=="busy"?"busy":ex.Message=="many"?"many":ex.Message=="missing"?"missing":"failed");
            return 3;
        }
    }
}
