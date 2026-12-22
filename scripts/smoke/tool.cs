// The Windows side of the smoke test: a text editor, a keyboard, a clipboard and a camera.
// Built with the csc.exe that comes with Windows (C# 5).
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Tool {
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  static byte Vk(string k) {
    switch (k) {
      case "ctrl": return 0x11; case "alt": return 0x12; case "shift": return 0x10;
      case "end": return 0x23; case "esc": return 0x1B; case "enter": return 0x0D;
      default: return (byte)char.ToUpperInvariant(k[0]);
    }
  }

  [STAThread] static int Main(string[] a) {
    SetProcessDPIAware();
    switch (a[0]) {
      case "edit": Application.Run(new Editor(a[1], a[2])); return 0;
      case "keys":
        string[] ks = a[1].Split('+');
        foreach (string k in ks) { keybd_event(Vk(k), 0, 0, UIntPtr.Zero); Thread.Sleep(25); }
        Array.Reverse(ks);
        foreach (string k in ks) { keybd_event(Vk(k), 0, 2, UIntPtr.Zero); Thread.Sleep(25); }
        return 0;
      case "clip": Clipboard.SetDataObject(a[1], true, 10, 100); return 0;
      case "getclip": Console.Out.Write(Clipboard.GetText()); return 0;
      case "front": StringBuilder s = new StringBuilder(300); GetWindowText(GetForegroundWindow(), s, 300); Console.Out.Write(s); return 0;
      case "shot":
        Rectangle r = Screen.PrimaryScreen.Bounds;
        using (Bitmap b = new Bitmap(r.Width, r.Height)) {
          using (Graphics g = Graphics.FromImage(b)) g.CopyFromScreen(0, 0, 0, 0, r.Size);
          b.Save(a[1], ImageFormat.Png);
        }
        return 0;
    }
    return 2;
  }

  class Editor : Form {
    public Editor(string file, string text) {
      Text = "Smoke editor"; Width = 640; Height = 300; StartPosition = FormStartPosition.Manual; Location = new Point(60, 420);
      TextBox box = new TextBox { Multiline = true, Dock = DockStyle.Fill, Font = new Font("Segoe UI", 16), Text = text };
      Controls.Add(box);
      box.TextChanged += delegate { File.WriteAllText(file, box.Text); };
      // Like a menu or an inline edit: leaving the window is noted, so a stolen focus shows up.
      Deactivate += delegate { File.AppendAllText(file + ".blur", "x"); };
      Shown += delegate { TopMost = true; SetForegroundWindow(Handle); Activate(); TopMost = false; box.Focus(); box.SelectAll(); File.WriteAllText(file, box.Text); };
    }
  }
}
