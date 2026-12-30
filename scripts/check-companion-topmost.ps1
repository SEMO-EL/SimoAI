$ErrorActionPreference = "Stop"
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class CompanionWindowProbe {
  public delegate bool WindowCallback(IntPtr window, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int length);
  public static string[] Inspect() {
    var found = new List<string>();
    EnumWindows((window, parameter) => {
      var title = new StringBuilder(256); GetWindowText(window, title, 256);
      var kind = new StringBuilder(128); GetClassName(window, kind, 128);
      if (IsWindowVisible(window) && kind.ToString().Contains("Chrome_Widget") && title.ToString().StartsWith("SimoAI"))
        found.Add(title + " | always-on-top=" + ((GetWindowLong(window, -20) & 8) != 0));
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
'@
[CompanionWindowProbe]::Inspect()
