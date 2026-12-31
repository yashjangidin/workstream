using System.IO;
using System.Windows;

namespace Workstream.Agent;

internal static class Program {
    public static readonly string Version = typeof(Program).Assembly.GetName().Version!.ToString(3);
#if DEBUG
    // The practice setup (npm run practice). A debug build never touches live data or an installed copy.
    public static readonly string Api = Environment.GetEnvironmentVariable("WORKSTREAM_API") ?? "http://127.0.0.1:8090";
    static readonly string? DataDirectory = Path.Combine(Path.GetTempPath(), "workstream-practice");
    const string Name = @"Local\WorkstreamEmployeeAgentPractice";
#else
    public const string Api = "https://workstream-api-tlk3.onrender.com";
    static readonly string? DataDirectory = null;
    const string Name = @"Local\WorkstreamEmployeeAgent";
#endif
    public const string Website = "https://workstream.pages.dev";

    [STAThread]
    static void Main(string[] args) {
        if (args.Contains("--unregister")) { Unregister(); return; }
        using var show = new EventWaitHandle(false, EventResetMode.AutoReset, Name + "Show");
        using var mutex = new Mutex(true, Name, out var first);
        if (!first) { show.Set(); return; } // already running: bring that window up

        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        app.DispatcherUnhandledException += (_, e) => { Report(e.Exception); e.Handled = true; }; // the timer goes on
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Report(e.ExceptionObject as Exception);
        using var tracker = new Tracker(new Store(DataDirectory), Api);
        Theme.Apply(app);
        var window = new MainWindow(tracker);
        ThreadPool.RegisterWaitForSingleObject(show, (_, _) => window.Dispatcher.BeginInvoke(window.Open), null, -1, false);
        if (!args.Contains("--tray") || !tracker.State.Paired) window.Open();
        app.Run();
    }

    /// <summary>Kept on this PC only, for support. No personal data.</summary>
    static void Report(Exception? e) {
        try {
            var file = Path.Combine(DataDirectory ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Workstream"), "errors.log");
            if (File.Exists(file) && new FileInfo(file).Length > 200_000) File.Delete(file);
            File.AppendAllText(file, $"{DateTime.Now:s} {Version} {e}{Environment.NewLine}");
        } catch (IOException) { }
    }

    static void Unregister() {
        try {
            using var tracker = new Tracker(new Store(DataDirectory), Api);
            Task.Run(tracker.Unpair).Wait(TimeSpan.FromSeconds(20));
        } catch { /* Offline: uninstalling still goes on. */ }
    }
}
