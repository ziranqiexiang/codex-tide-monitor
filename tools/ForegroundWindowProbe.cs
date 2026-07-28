using System;
using System.Diagnostics;
using Microsoft.Win32;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class ForegroundWindowProbe
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MonitorInfo
    {
        public uint Size;
        public Rect Monitor;
        public Rect Work;
        public uint Flags;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr window, out Rect rectangle);

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern int GetClassName(IntPtr window, StringBuilder className, int maximumCount);

    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr window, int index);

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect value, int valueSize);

    private static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        if (args.Length == 3 && args[0] == "--set-login-item")
        {
            try
            {
                if (String.IsNullOrWhiteSpace(args[2]) || args[2].Contains("\""))
                {
                    return 9;
                }
                var command = "\"" + args[2] + "\" --autostart";
                using (var key = Registry.CurrentUser.CreateSubKey(
                    @"Software\Microsoft\Windows\CurrentVersion\Run"))
                {
                    if (key == null)
                    {
                        return 5;
                    }
                    key.SetValue(args[1], command, RegistryValueKind.String);
                    return String.Equals(key.GetValue(args[1]) as string, command,
                        StringComparison.Ordinal) ? 0 : 6;
                }
            }
            catch
            {
                return 7;
            }
        }
        if (args.Length == 2 && args[0] == "--delete-login-item")
        {
            try
            {
                using (var key = Registry.CurrentUser.CreateSubKey(
                    @"Software\Microsoft\Windows\CurrentVersion\Run"))
                {
                    if (key == null)
                    {
                        return 5;
                    }
                    key.DeleteValue(args[1], false);
                    return key.GetValue(args[1]) == null ? 0 : 8;
                }
            }
            catch
            {
                return 7;
            }
        }
        for (var index = 0; index < args.Length - 1; index++)
        {
            if (args[index] == "--process-path")
            {
                int processId;
                if (!Int32.TryParse(args[index + 1], out processId))
                {
                    return 2;
                }
                try
                {
                    using (var target = Process.GetProcessById(processId))
                    {
                        var module = target.MainModule;
                        if (module == null || String.IsNullOrWhiteSpace(module.FileName))
                        {
                            return 3;
                        }
                        Console.WriteLine(module.FileName);
                        return 0;
                    }
                }
                catch
                {
                    return 4;
                }
            }
        }

        uint excludedPid = 0;
        for (var index = 0; index < args.Length - 1; index++)
        {
            if (args[index] == "--exclude-pid")
            {
                UInt32.TryParse(args[index + 1], out excludedPid);
            }
        }

        bool? previous = null;
        while (true)
        {
            var current = IsForegroundFullscreen(excludedPid);
            if (!previous.HasValue || previous.Value != current)
            {
                Console.WriteLine(current ? "{\"fullScreen\":true}" : "{\"fullScreen\":false}");
                Console.Out.Flush();
                previous = current;
            }
            Thread.Sleep(750);
        }
    }

    private static bool IsForegroundFullscreen(uint excludedPid)
    {
        var window = GetForegroundWindow();
        if (window == IntPtr.Zero || IsIconic(window))
        {
            return false;
        }

        uint processId;
        GetWindowThreadProcessId(window, out processId);
        if (excludedPid != 0 && processId == excludedPid)
        {
            return false;
        }

        var className = new StringBuilder(128);
        GetClassName(window, className, className.Capacity);
        var windowClass = className.ToString();
        if (windowClass == "Progman" || windowClass == "WorkerW" || windowClass == "Shell_TrayWnd")
        {
            return false;
        }

        const int styleIndex = -16;
        const int captionStyle = 0x00C00000;
        var style = GetWindowLong(window, styleIndex);
        if ((style & captionStyle) != 0)
        {
            // A normal maximized window can extend behind the taskbar. It is not
            // an immersive full-screen surface and must not hide the monitor.
            return false;
        }

        Rect bounds;
        const int extendedFrameBounds = 9;
        if (DwmGetWindowAttribute(window, extendedFrameBounds, out bounds, Marshal.SizeOf(typeof(Rect))) != 0 &&
            !GetWindowRect(window, out bounds))
        {
            return false;
        }

        var monitorHandle = MonitorFromWindow(window, 2);
        var monitor = new MonitorInfo { Size = (uint)Marshal.SizeOf(typeof(MonitorInfo)) };
        if (monitorHandle == IntPtr.Zero || !GetMonitorInfo(monitorHandle, ref monitor))
        {
            return false;
        }

        const int tolerance = 2;
        return bounds.Left <= monitor.Monitor.Left + tolerance &&
               bounds.Top <= monitor.Monitor.Top + tolerance &&
               bounds.Right >= monitor.Monitor.Right - tolerance &&
               bounds.Bottom >= monitor.Monitor.Bottom - tolerance;
    }
}
