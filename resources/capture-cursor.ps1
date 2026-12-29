param(
  [Parameter(Mandatory = $true)][int]$X,
  [Parameter(Mandatory = $true)][int]$Y,
  [Parameter(Mandatory = $true)][int]$Width,
  [Parameter(Mandatory = $true)][int]$Height
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class SnapleafCursorShot {
  [StructLayout(LayoutKind.Sequential)]
  struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  struct ICONINFO {
    public bool fIcon;
    public int xHotspot;
    public int yHotspot;
    public IntPtr hbmMask;
    public IntPtr hbmColor;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct CURSORINFO {
    public int cbSize;
    public int flags;
    public IntPtr hCursor;
    public POINT ptScreenPos;
  }

  [DllImport("user32.dll")] static extern bool GetCursorInfo(out CURSORINFO pci);
  [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr hIcon, out ICONINFO pii);
  [DllImport("user32.dll")] static extern IntPtr CopyIcon(IntPtr hIcon);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr hIcon);
  [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int xLeft, int yTop, IntPtr hIcon, int cxWidth, int cyWidth, int istepIfAniCur, IntPtr hbrFlickerFreeDraw, int diFlags);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int value);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);

  public static string Capture(int x, int y, int width, int height) {
    try { SetProcessDpiAwareness(2); }
    catch { try { SetProcessDPIAware(); } catch { } }
    using (var bitmap = new Bitmap(width, height, PixelFormat.Format32bppPArgb))
    using (var graphics = Graphics.FromImage(bitmap)) {
      graphics.CopyFromScreen(x, y, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
      var cursor = new CURSORINFO();
      cursor.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
      if (GetCursorInfo(out cursor) && (cursor.flags & 1) != 0 && cursor.hCursor != IntPtr.Zero) {
        var icon = CopyIcon(cursor.hCursor);
        if (icon != IntPtr.Zero) {
          var info = new ICONINFO();
          if (GetIconInfo(icon, out info)) {
            var hdc = graphics.GetHdc();
            try {
              int px = cursor.ptScreenPos.X - x - info.xHotspot;
              int py = cursor.ptScreenPos.Y - y - info.yHotspot;
              DrawIconEx(hdc, px, py, icon, 0, 0, 0, IntPtr.Zero, 3);
            } finally {
              graphics.ReleaseHdc(hdc);
            }
            if (info.hbmMask != IntPtr.Zero) DeleteObject(info.hbmMask);
            if (info.hbmColor != IntPtr.Zero) DeleteObject(info.hbmColor);
          }
          DestroyIcon(icon);
        }
      }
      using (var stream = new MemoryStream()) {
        bitmap.Save(stream, ImageFormat.Png);
        return Convert.ToBase64String(stream.ToArray());
      }
    }
  }
}
"@ -ReferencedAssemblies System.Drawing

[SnapleafCursorShot]::Capture($X, $Y, $Width, $Height)
