// The Windows side of the smoke test: a text editor, a keyboard, a clipboard and a camera.
// Built with the csc.exe that comes with Windows (C# 5).
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Diagnostics;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Windows.Forms;

static class Tool {
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint what, uint a, IntPtr on, uint tell);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Each f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string kind, string title);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] struct Spot { public int X, Y; }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Spot p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint flags);
  // Above all ordinary windows and below those that are always on top. Windows puts a new window of a program that is
  // not in front behind the windows of the one that is, and then a test looks at the wrong one.
  static void Raise(IntPtr h) {
    const uint STAY = 1 | 2 | 0x10; // no size, no move, not activated
    SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, STAY); SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, STAY);
  }
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint which);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int what);
  // What lies at this place, and what has the keyboard: said beside the answer, for when it is not the one expected.
  static string Under(int x, int y) {
    Spot p = new Spot(); p.X = x; p.Y = y;
    IntPtr h = WindowFromPoint(p);
    return "under " + Which(h) + ", in " + Which(GetAncestor(h, 2)) + ", front " + Which(GetForegroundWindow());
  }
  static int Bring(string program) {
    IntPtr found = IntPtr.Zero;
    for (int i = 0; i < 60 && found == IntPtr.Zero; i++) {
      EnumWindows(delegate(IntPtr h, IntPtr l) {
        Rect r; uint pid; GetWindowThreadProcessId(h, out pid);
        if (!IsWindowVisible(h) || Title(h) == "" || !GetWindowRect(h, out r) || r.R - r.L < 200) return true;
        try { if (Process.GetProcessById((int)pid).ProcessName == program) { found = h; return false; } } catch (ArgumentException) { }
        return true;
      }, IntPtr.Zero);
      if (found == IntPtr.Zero) Thread.Sleep(500);
    }
    if (found != IntPtr.Zero && GetForegroundWindow() != found) {
      Rect at; Raise(found); Thread.Sleep(200); GetWindowRect(found, out at);
      Main(new string[] { "click", ((at.L + at.R) / 2).ToString(), (at.T + 14).ToString() }); Thread.Sleep(500);
    }
    Console.Out.Write(found == IntPtr.Zero ? "no window of " + program : Title(GetForegroundWindow())); return 0;
  }
  // A window in words: what it is, and its extended style.
  static string Which(IntPtr h) {
    StringBuilder c = new StringBuilder(200); GetClassName(h, c, 200);
    return "'" + Title(h) + "' " + c + " " + GetWindowLongPtr(h, -20).ToInt64().ToString("x");
  }
  struct Rect { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int what, out Rect r, int size);

  static byte Vk(string k) {
    switch (k) {
      case "ctrl": return 0x11; case "alt": return 0x12; case "shift": return 0x10;
      case "end": return 0x23; case "esc": return 0x1B; case "enter": return 0x0D;
      default: return (byte)char.ToUpperInvariant(k[0]);
    }
  }

  [STAThread] static int Main(string[] a) {
    SetProcessDPIAware();
    if (a[0] == "keys" || a[0] == "pixels" || a[0] == "time") Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.High; // the clock itself must not wait
    switch (a[0]) {
      case "edit": Application.Run(new Editor(a[1], a[2])); return 0;
      // player <file>: a film with a subtitle of its own. Each line "what is said<tab>what is shown".
      case "player": Application.Run(new Player(File.ReadAllLines(a[1], Encoding.UTF8))); return 0;
      case "keys":
        string[] ks = a[1].Split('+');
        foreach (string k in ks) { keybd_event(Vk(k), 0, 0, UIntPtr.Zero); Thread.Sleep(25); }
        Array.Reverse(ks);
        foreach (string k in ks) { keybd_event(Vk(k), 0, 2, UIntPtr.Zero); Thread.Sleep(25); }
        return 0;
      case "type": SendKeys.SendWait(a[1]); return 0;
      case "doubleclick":
        for (int i = 0; i < 2; i++) { Main(new string[] { "click", a[1], a[2] }); Thread.Sleep(60); }
        return 0;
      // find <text>: where the last such text stands in the terminal in front, "x y" of its middle.
      case "find": {
        object p;
        if (!AutomationElement.FocusedElement.TryGetCurrentPattern(TextPattern.Pattern, out p)) return 1;
        TextPatternRange there = ((TextPattern)p).DocumentRange.FindText(a[1], true, false);
        if (there == null) return 1;
        System.Windows.Rect[] boxes = there.GetBoundingRectangles();
        if (boxes.Length == 0) return 1;
        Console.Out.Write((int)(boxes[0].X + boxes[0].Width / 2) + " " + (int)(boxes[0].Y + boxes[0].Height / 2));
        return 0;
      }
      case "clip": Clipboard.SetDataObject(a[1], true, 10, 100); return 0;
      case "drag": {
        int x0 = int.Parse(a[1]), y0 = int.Parse(a[2]), x1 = int.Parse(a[3]), y1 = int.Parse(a[4]);
        Cursor.Position = new Point(x0, y0); Thread.Sleep(200); mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        for (int i = 1; i <= 12; i++) {
          Thread.Sleep(30); Cursor.Position = new Point(x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12); mouse_event(1, 0, 0, 0, UIntPtr.Zero);
          if (i == 8 && a.Length > 5) Main(new string[] { "shot", a[5] });
        }
        Thread.Sleep(200); mouse_event(4, 0, 0, 0, UIntPtr.Zero); return 0;
      }
      case "click":
        Cursor.Position = new Point(int.Parse(a[1]), int.Parse(a[2]));
        mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(40); mouse_event(4, 0, 0, 0, UIntPtr.Zero); return 0;
      case "point": Cursor.Position = new Point(int.Parse(a[1]), int.Parse(a[2])); return 0;
      // probe <x> <y>: does a click there reach a window of ours, or does something above take it?
      case "probe": {
        Probe spot = new Probe(int.Parse(a[1]), int.Parse(a[2]));
        new Thread(delegate() {
          Thread.Sleep(500);
          Console.Error.Write(Under(int.Parse(a[1]), int.Parse(a[2])));
          Main(new string[] { "click", a[1], a[2] }); Thread.Sleep(400);
          Console.Out.Write(spot.Hit ? "yes" : "no"); Console.Out.Flush(); Environment.Exit(0);
        }).Start();
        Application.Run(spot); return 0;
      }
      case "kinds": Console.Out.Write(String.Join(" ", Clipboard.GetDataObject().GetFormats(false))); return 0;
      case "getclip": Console.Out.Write(Clipboard.GetText()); return 0;
      case "front": StringBuilder s = new StringBuilder(300); GetWindowText(GetForegroundWindow(), s, 300); Console.Out.Write(s); return 0;
      case "inner": return Inner();
      // to-front <program>: its window to the front, as somebody who clicks on its title. Says what is in front then.
      case "to-front": return Bring(a[1]);
      // The window with this title, if it is on the screen: "x y width height".
      // A Windows Server asks its programs for less movement: here they are to move as on a computer of somebody.
      case "animations": Console.WriteLine(SystemParametersInfo(0x1043, 0, (IntPtr)1, 2) ? "on" : "no"); return 0;
      case "window": {
        IntPtr there = FindWindow(null, a[1]); Rect box;
        if (there != IntPtr.Zero && IsWindowVisible(there) && GetWindowRect(there, out box)) Console.Out.Write(box.L + " " + box.T + " " + (box.R - box.L) + " " + (box.B - box.T));
        return 0;
      }
      // wide <pixels>: the window without a title that is this wide, if it is on the screen.
      case "wide":
        EnumWindows(delegate(IntPtr wnd, IntPtr more) {
          Rect at;
          if (!IsWindowVisible(wnd) || GetWindowText(wnd, new StringBuilder(9), 9) > 0 || DwmGetWindowAttribute(wnd, 9, out at, 16) != 0 || Math.Abs(at.R - at.L - int.Parse(a[1])) > 3) return true; // as it is seen, without the frame that is not
          Console.Out.Write(at.L + " " + at.T + " " + (at.R - at.L) + " " + (at.B - at.T));
          return false;
        }, IntPtr.Zero);
        return 0;
      // bring <title>: a click on the title bar of the window whose title has this in it. A new
      // window does not always get the keyboard by itself. Prints what is in front afterwards.
      case "bring": {
        IntPtr wanted = IntPtr.Zero; StringBuilder all = new StringBuilder();
        EnumWindows(delegate(IntPtr wnd, IntPtr more) {
          if (!IsWindowVisible(wnd) || Title(wnd) == "") return true;
          all.Append(Title(wnd)).Append(" | ");
          if (wanted == IntPtr.Zero && Title(wnd).Contains(a[1])) wanted = wnd;
          return true;
        }, IntPtr.Zero);
        Rect at;
        if (wanted == IntPtr.Zero || !GetWindowRect(wanted, out at)) { Console.Out.Write("not among: " + all); return 1; }
        Main(new string[] { "click", (at.L + (at.R - at.L) * 6 / 10).ToString(), (at.T + 14).ToString() }); Thread.Sleep(300);
        Console.Out.Write(Title(GetForegroundWindow())); return 0;
      }
      case "size": Console.Out.Write(Screen.PrimaryScreen.WorkingArea.Left + Screen.PrimaryScreen.WorkingArea.Width / 2); return 0;
      // press <regex> [n]: the (n-th) button of the app's window with this name, as a screen reader does it.
      case "press": return Press(new Regex(a[1]), a.Length > 2 ? int.Parse(a[2]) : 1, a.Length > 3 ? a[3] : null);
      // texts <program>: what stands in its windows without a title, as a screen reader reads it.
      case "texts":
        foreach (AutomationElement ours in Windows(a[1])) {
          if (ours.Current.Name == "VibeTranslate") continue;
          foreach (AutomationElement part in ours.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text)))
            try { Console.Out.Write(part.Current.Name + " | "); } catch (ElementNotAvailableException) { }
        }
        return 0;
      // burn <threads> <seconds>: a computer with too much to do, all of it ordinary programs.
      case "burn":
        Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.Normal;
        DateTime stop = DateTime.UtcNow.AddSeconds(int.Parse(a[2]));
        for (int i = 0; i < int.Parse(a[1]); i++) new Thread(delegate() { double d = 1; while (DateTime.UtcNow < stop) for (int k = 0; k < 100000; k++) d = Math.Sqrt(d + k); }).Start();
        return 0;
      // time <keys> <x> <y> <limit>: ms from the last key going down until that place is black.
      case "time": {
        string[] keys = a[1].Split('+'); int px = int.Parse(a[2]), py = int.Parse(a[3]), limit = int.Parse(a[4]);
        for (int i = 0; i < keys.Length - 1; i++) { keybd_event(Vk(keys[i]), 0, 0, UIntPtr.Zero); Thread.Sleep(25); }
        Stopwatch clock = Stopwatch.StartNew();
        keybd_event(Vk(keys[keys.Length - 1]), 0, 0, UIntPtr.Zero); Thread.Sleep(20);
        Array.Reverse(keys);
        foreach (string k in keys) keybd_event(Vk(k), 0, 2, UIntPtr.Zero);
        using (Bitmap b = new Bitmap(1, 1)) using (Graphics g = Graphics.FromImage(b))
          while (clock.ElapsedMilliseconds < limit) {
            g.CopyFromScreen(px, py, 0, 0, new Size(1, 1));
            if ((b.GetPixel(0, 0).ToArgb() & 0xffffff) == 0) { Console.Out.Write(clock.ElapsedMilliseconds); return 0; }
            Thread.Sleep(3);
          }
        Console.Out.Write(-1); return 0;
      }
      // The colours at "x,y" places of the screen, one after the other.
      case "pixels":
        using (Bitmap b = new Bitmap(1, 1)) using (Graphics g = Graphics.FromImage(b))
          for (int i = 1; i < a.Length; i++) {
            string[] at = a[i].Split(',');
            g.CopyFromScreen(int.Parse(at[0]), int.Parse(at[1]), 0, 0, new Size(1, 1));
            Console.Out.Write((i > 1 ? " " : "") + b.GetPixel(0, 0).ToArgb().ToString("x8").Substring(2));
          }
        return 0;
      // film <file> <pictures> <ms between> <x> <y> <w> <h>: under each other, in one file.
      case "film":
        int n = int.Parse(a[2]), ms = int.Parse(a[3]), w = int.Parse(a[6]), h = int.Parse(a[7]);
        using (Bitmap b = new Bitmap(w, n * (h + 2))) {
          using (Graphics g = Graphics.FromImage(b))
            for (int i = 0; i < n; i++) {
              g.CopyFromScreen(int.Parse(a[4]), int.Parse(a[5]), 0, i * (h + 2), new Size(w, h));
              Thread.Sleep(ms);
            }
          b.Save(a[1], ImageFormat.Png);
        }
        return 0;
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

  // A small window that never takes the keyboard.
  class Probe : Form {
    public volatile bool Hit;
    public Probe(int x, int y) {
      FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.Manual; ShowInTaskbar = false;
      BackColor = Color.HotPink; Location = new Point(x - 20, y - 6); MinimumSize = Size = new Size(40, 12);
      MouseDown += delegate { Hit = true; };
    }
    protected override void OnShown(EventArgs e) { base.OnShown(e); Raise(Handle); }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get { CreateParams p = base.CreateParams; p.ExStyle |= 0x08000080; return p; } }
  }

  static string Title(IntPtr h) { StringBuilder s = new StringBuilder(300); GetWindowText(h, s, 300); return s.ToString(); }

  // Bring the inner window of our page to the front, as Windows does now and then by itself, and
  // say what is in front then.
  static int Inner() {
    IntPtr page = IntPtr.Zero;
    EnumChildWindows(FindWindow(null, "VibeTranslate"), delegate(IntPtr h, IntPtr l) { if (Title(h) == "Chrome Legacy Window") page = h; return true; }, IntPtr.Zero);
    if (page == IntPtr.Zero) { Console.Out.Write("no inner window"); return 1; }
    // The app looks every 300 ms.
    for (int i = 0; i < 10; i++) { SetForegroundWindow(page); Thread.Sleep(100); }
    Console.Out.Write(Title(GetForegroundWindow())); return 0;
  }

  // The windows with the app's title, or all those of a program.
  static System.Collections.Generic.List<AutomationElement> Windows(string program) {
    System.Collections.Generic.List<AutomationElement> all = new System.Collections.Generic.List<AutomationElement>();
    if (program == null) foreach (AutomationElement w in AutomationElement.RootElement.FindAll(TreeScope.Children, new PropertyCondition(AutomationElement.NameProperty, "VibeTranslate"))) all.Add(w);
    else foreach (Process p in Process.GetProcessesByName(program))
      foreach (AutomationElement w in AutomationElement.RootElement.FindAll(TreeScope.Children, new PropertyCondition(AutomationElement.ProcessIdProperty, p.Id))) all.Add(w);
    return all;
  }

  static int Press(Regex name, int nth, string program) {
    DateTime end = DateTime.UtcNow.AddSeconds(12);
    StringBuilder seen = new StringBuilder();
    while (DateTime.UtcNow < end) {
      seen.Clear(); int found = 0;
      foreach (AutomationElement w in Windows(program))
        foreach (AutomationElement b in w.FindAll(TreeScope.Descendants, new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.RadioButton)))) {
          string n; object p;
          try { n = b.Current.Name.Trim(); } catch (ElementNotAvailableException) { continue; }
          seen.Append(n).Append('|');
          if (!name.IsMatch(n) || ++found < nth) continue;
          if (b.TryGetCurrentPattern(InvokePattern.Pattern, out p)) ((InvokePattern)p).Invoke();
          else if (b.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) ((SelectionItemPattern)p).Select();
          else if (b.TryGetCurrentPattern(TogglePattern.Pattern, out p)) ((TogglePattern)p).Toggle();
          else { Console.Out.Write("cannot be pressed: " + n); return 1; }
          Console.Out.Write("pressed"); return 0;
        }
      Thread.Sleep(400);
    }
    Console.Out.Write("not there, but: " + seen); return 1;
  }

  // Black, with a menu at the top as a page has it, and low in the middle a subtitle that is there when
  // its sentence begins. The voice is that of Windows. What nobody says stands there for some seconds.
  // When each one comes up is told, and the window stays until it is stopped.
  class Player : Form {
    readonly Label shown = new Label { Dock = DockStyle.Bottom, Height = 150, ForeColor = Color.White, Font = new Font("Segoe UI", 21, FontStyle.Bold), TextAlign = ContentAlignment.TopCenter };
    public Player(string[] lines) {
      Text = "Smoke film"; BackColor = Color.Black; StartPosition = FormStartPosition.Manual; Location = new Point(40, 20); Size = new Size(960, 560);
      Controls.Add(shown);
      Controls.Add(new Label { Dock = DockStyle.Top, Height = 40, ForeColor = Color.Silver, Font = new Font("Segoe UI", 12), Text = "Home     Films     Series     My list     Sign in" });
      Shown += delegate {
        TopMost = true; SetForegroundWindow(Handle); Activate(); TopMost = false;
        Thread film = new Thread(delegate() {
          Type kind = Type.GetTypeFromProgID("SAPI.SpVoice");
          object voice = Activator.CreateInstance(kind);
          Thread.Sleep(1500);
          foreach (string line in lines) {
            string[] both = line.Split('\t');
            Put(both[1]);
            if (both[0] == "") Thread.Sleep(6000); else kind.InvokeMember("Speak", System.Reflection.BindingFlags.InvokeMethod, null, voice, new object[] { both[0] });
            Put("");
            Thread.Sleep(350);
          }
          Tell("end");
        });
        film.SetApartmentState(ApartmentState.STA); film.IsBackground = true; film.Start();
      };
    }
    void Put(string text) { Invoke(new MethodInvoker(delegate { shown.Text = text; shown.Refresh(); })); if (text != "") Tell(text); }
    static void Tell(string what) { Console.Out.WriteLine((long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds + " " + what); Console.Out.Flush(); }
  }

  class Editor : Form {
    public Editor(string file, string text) {
      Text = "Smoke editor"; Width = 640; Height = 300; StartPosition = FormStartPosition.Manual; Location = new Point(60, 420);
      TextBox box = new TextBox { Multiline = true, Dock = DockStyle.Fill, Font = new Font("Segoe UI", 16), Text = text };
      // Such a field does not know Ctrl+A by itself.
      box.KeyDown += delegate(object o, KeyEventArgs k) { if (k.Control && !k.Alt && k.KeyCode == Keys.A) { box.SelectAll(); k.SuppressKeyPress = true; } };
      Controls.Add(box);
      box.TextChanged += delegate { File.WriteAllText(file, box.Text); };
      // Like a menu or an inline edit: leaving the window is noted, so a stolen focus shows up.
      Deactivate += delegate { File.AppendAllText(file + ".blur", "x"); };
      Shown += delegate { TopMost = true; SetForegroundWindow(Handle); Activate(); TopMost = false; box.Focus(); box.SelectAll(); File.WriteAllText(file, box.Text);
        // Not let to the front: a click on the title is always obeyed, and leaves the selection as it is.
        if (GetForegroundWindow() != Handle) { Main(new string[] { "click", (Left + 220).ToString(), (Top + 14).ToString() }); }
      };
    }
  }
}
