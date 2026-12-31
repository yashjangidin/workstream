using System.Diagnostics;
using System.Globalization;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Win32;
using Forms = System.Windows.Forms;

namespace Workstream.Agent;

internal partial class MainWindow : Window {
    sealed record Choice(string Text, LocalSession? Session) { public override string ToString() => Text; }
    sealed record Day(DateTime Date) { public override string ToString() => Date.ToString("ddd, d MMM", CultureInfo.InvariantCulture); }

    readonly Tracker tracker;
    readonly Forms.NotifyIcon tray;
    readonly Forms.ToolStripMenuItem trayToggle;
    readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(1) };
    bool leaving, correcting;
    string shownLog = "", shownTip = "";

    public MainWindow(Tracker tracker) {
        this.tracker = tracker;
        InitializeComponent();
        VersionText.Text = "Version " + Program.Version;

        trayToggle = new Forms.ToolStripMenuItem("Start timer", null, (_, _) => { tracker.Toggle(); Draw(); });
        var menu = new Forms.ContextMenuStrip();
        menu.Items.AddRange([new Forms.ToolStripMenuItem("Open Workstream", null, (_, _) => Open()), trayToggle, new Forms.ToolStripSeparator(), new Forms.ToolStripMenuItem("Exit", null, (_, _) => Quit())]);
        using var icon = Application.GetResourceStream(new Uri("pack://application:,,,/Assets/workstream.ico")).Stream;
        tray = new Forms.NotifyIcon { Icon = new System.Drawing.Icon(icon), Text = "Workstream", ContextMenuStrip = menu, Visible = true };
        tray.MouseClick += (_, e) => { if (e.Button == Forms.MouseButtons.Left) Open(); };
        tray.BalloonTipClicked += (_, _) => Open();

        tracker.Alert += text => tray.ShowBalloonTip(10_000, "Workstream", text, Forms.ToolTipIcon.Info);
        SystemEvents.SessionSwitch += OnSessionSwitch;
        SystemEvents.PowerModeChanged += OnPower;
        NetworkChange.NetworkAvailabilityChanged += OnNetwork;
        timer.Tick += (_, _) => { tracker.Tick(Inactive()); Draw(); };
        timer.Start();
        SourceInitialized += (_, _) => PaintTitleBar();
        Activated += (_, _) => PaintTitleBar(); // Windows may have changed between light and dark
        Draw();
    }

    public void Open() {
        Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Activate();
    }
    protected override void OnClosing(System.ComponentModel.CancelEventArgs e) {
        if (!leaving) { // keep counting next to the clock
            e.Cancel = true;
            Hide();
            if (tracker.Running) tray.ShowBalloonTip(5000, "Workstream", "The timer is still running here, next to the clock.", Forms.ToolTipIcon.Info);
        }
        base.OnClosing(e);
    }
    void Quit() {
        if (tracker.Running) {
            Open();
            if (MessageBox.Show(this, "This stops your timer. Exit Workstream?", "Workstream", MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes) return;
            tracker.Toggle();
        }
        leaving = true;
        timer.Stop();
        tray.Dispose();
        SystemEvents.SessionSwitch -= OnSessionSwitch;
        SystemEvents.PowerModeChanged -= OnPower;
        NetworkChange.NetworkAvailabilityChanged -= OnNetwork;
        Application.Current.Shutdown();
    }

    void OnSessionSwitch(object sender, SessionSwitchEventArgs e) {
        if (e.Reason is SessionSwitchReason.SessionLock or SessionSwitchReason.ConsoleDisconnect or SessionSwitchReason.RemoteDisconnect) Dispatcher.Invoke(() => tracker.SetAway(true));
        if (e.Reason is SessionSwitchReason.SessionUnlock or SessionSwitchReason.ConsoleConnect or SessionSwitchReason.RemoteConnect) Dispatcher.Invoke(() => tracker.SetAway(false));
    }
    void OnNetwork(object? sender, NetworkAvailabilityEventArgs e) { if (e.IsAvailable) Dispatcher.BeginInvoke(tracker.RetryNow); }
    void OnPower(object sender, PowerModeChangedEventArgs e) {
        if (e.Mode == PowerModes.StatusChange) return;
        Dispatcher.Invoke(() => tracker.SetAway(e.Mode == PowerModes.Suspend));
    }

    // ---- drawing ----

    void Draw() {
        var paired = tracker.State.Paired;
        if (!paired) correcting = false;
        Show(ConnectPage, !paired); Show(TimerPage, paired && !correcting); Show(CorrectionPage, paired && correcting);
        Show(ConnectionChip, paired);
        if (!paired) {
            if (tracker.Notice != "" && ConnectError.Text == "") Say(ConnectError, tracker.Notice);
            Tip("Workstream: not connected", "Start timer", false);
            return;
        }
        ConnectionText.Text = tracker.Connection switch { Connection.Online => "Connected", Connection.Offline => "Offline, time is saved", _ => "Connecting" };
        ConnectionDot.SetResourceReference(System.Windows.Shapes.Shape.FillProperty, tracker.Connection == Connection.Online ? "Green" : "Purple");

        var s = tracker.State;
        Hello.Text = "Hello, " + s.EmployeeName.Split(' ')[0];
        Company.Text = s.CompanyName; Show(Company, s.CompanyName != "");
        NoticeText.Text = tracker.Notice; Show(NoticeCard, tracker.Notice != "");

        var session = tracker.Session();
        var today = tracker.Today();
        TimerText.Text = Clock(session.Timer - session.Idle);
        StatusText.Text = !tracker.Running ? "Timer is off" : tracker.Idle ? "Idle" : "Working";
        StatusChip.SetResourceReference(Border.BackgroundProperty, !tracker.Running ? "Card" : tracker.Idle ? "Soft" : "Green");
        StatusText.SetResourceReference(TextBlock.ForegroundProperty, "Text");
        if (tracker.Running && !tracker.Idle) StatusText.Foreground = Brushes.White;
        SessionText.Text = tracker.Running ? $"Started {tracker.Local(s.StartedAt):HH:mm}" + (session.Idle >= 60_000 ? $", {Short(session.Idle)} idle taken off" : "") : "Press start when you begin to work";
        ToggleButton.Content = tracker.Running ? "Stop timer" : "Start timer";
        ToggleButton.SetResourceReference(StyleProperty, tracker.Running ? "Danger" : "Primary");

        var worked = today.Timer - today.Idle;
        var goal = s.RequiredDailySeconds * 1000L;
        TodayWorked.Text = Short(worked); TodayIdle.Text = Short(today.Idle); TodayLeft.Text = Short(Math.Max(0, goal - worked));
        GoalText.Text = "Goal " + Short(goal);
        MeterFill.Width = goal > 0 ? Meter.ActualWidth * Math.Min(1, (double)worked / goal) : 0;
        RulesText.Text = $"Idle starts after {Minutes(s.IdleThresholdSeconds)} without mouse or keyboard. The timer stops by itself after {Minutes(s.AutoStopIdleSeconds)} idle" + (s.StopTime != "" ? $", and every day at {s.StopTime}." : ".");
        DrawLog();
        Tip($"Workstream: {StatusText.Text}, {Short(worked)} today", (string)ToggleButton.Content, true);
    }
    void DrawLog() {
        var rows = tracker.RecentLog(6);
        var key = string.Join('|', rows.Select(r => r.At + r.Event)) + tracker.Local(tracker.Now).Date;
        if (key == shownLog) return;
        shownLog = key;
        LogList.Children.Clear();
        if (rows.Count == 0) LogList.Children.Add(Row("Nothing yet", "", ""));
        foreach (var r in rows) LogList.Children.Add(Row(r.Event, r.Details, When(r.At)));
    }
    string When(long at) {
        var time = tracker.Local(at);
        return time.Date == tracker.Local(tracker.Now).Date ? time.ToString("HH:mm") : time.ToString("d MMM, HH:mm", CultureInfo.InvariantCulture);
    }
    static Border Row(string title, string detail, string side) {
        var text = new StackPanel();
        text.Children.Add(new TextBlock { Text = title, FontWeight = FontWeights.Medium, TextWrapping = TextWrapping.Wrap });
        if (detail != "") text.Children.Add(Small(detail));
        var right = Small(side);
        right.Margin = new Thickness(12, 1, 0, 0);
        DockPanel.SetDock(right, Dock.Right);
        var row = new Border { BorderThickness = new Thickness(0, 1, 0, 0), Padding = new Thickness(0, 9, 0, 9), Child = new DockPanel { Children = { right, text } } };
        row.SetResourceReference(Border.BorderBrushProperty, "Rule");
        return row;
    }
    static TextBlock Small(string text) { var block = new TextBlock { Text = text }; block.SetResourceReference(StyleProperty, "Quiet"); return block; }

    void Tip(string tip, string toggle, bool enabled) {
        if (tip == shownTip) return;
        shownTip = tip;
        tray.Text = tip;
        trayToggle.Text = toggle; trayToggle.Enabled = enabled;
    }
    static void Show(UIElement element, bool visible) => element.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
    static void Say(TextBlock box, string text) { box.Text = text; Show(box, text != ""); }
    static string Clock(long ms) => $"{ms / 3_600_000:00}:{ms / 60_000 % 60:00}:{ms / 1000 % 60:00}";
    static string Short(long ms) => $"{ms / 3_600_000}h {ms / 60_000 % 60:00}m";
    static string Minutes(int seconds) => seconds < 60 ? $"{seconds} seconds" : seconds < 120 ? "1 minute" : $"{seconds / 60} minutes";

    // ---- buttons ----

    void ToggleTimer(object sender, RoutedEventArgs e) { tracker.Toggle(); Draw(); }
    void OpenPrivacy(object sender, RoutedEventArgs e) => Process.Start(new ProcessStartInfo(Program.Website + "/privacy.html") { UseShellExecute = true })?.Dispose();
    void CodeKey(object sender, KeyEventArgs e) { if (e.Key == Key.Enter) Connect(sender, e); }
    async void Connect(object sender, RoutedEventArgs e) {
        if (!ConnectButton.IsEnabled) return;
        if (CodeBox.Text.Trim() == "") { Say(ConnectError, "Type the setup code first."); return; }
        ConnectButton.IsEnabled = false; ConnectButton.Content = "Connecting, up to a minute"; Say(ConnectError, "");
        try {
            var problem = await tracker.Pair(CodeBox.Text, Program.Version);
            if (problem == null) CodeBox.Text = "";
            Say(ConnectError, problem ?? "");
        } finally { ConnectButton.IsEnabled = true; ConnectButton.Content = "Connect"; }
        Draw();
    }

    void OpenCorrections(object sender, RoutedEventArgs e) {
        correcting = true;
        var today = tracker.Local(tracker.Now).Date;
        var days = Enumerable.Range(0, 31).Select(i => new Day(today.AddDays(-i))).ToList();
        StartDay.ItemsSource = days; StopDay.ItemsSource = days;
        SessionBox.ItemsSource = new[] { new Choice("Add time that was not recorded", null) }
            .Concat(tracker.RecentSessions().Where(s => tracker.Local(s.StartedAt).Date >= days[^1].Date).Select(s => new Choice($"Change {tracker.Local(s.StartedAt).ToString("d MMM, HH:mm", CultureInfo.InvariantCulture)} to {tracker.Local(s.StoppedAt):HH:mm}", s))).ToList();
        SessionBox.SelectedIndex = 0;
        ReasonBox.Text = ""; Say(CorrectionError, "");
        Draw();
        Scroller.ScrollToTop();
        _ = LoadRequests();
    }
    void CloseCorrections(object sender, RoutedEventArgs e) { correcting = false; Draw(); Scroller.ScrollToTop(); }
    void SessionPicked(object sender, SelectionChangedEventArgs e) {
        if (SessionBox.SelectedItem is not Choice choice) return;
        var now = tracker.Local(tracker.Now);
        var (from, to) = choice.Session is { } s ? (tracker.Local(s.StartedAt), tracker.Local(s.StoppedAt)) : (now.AddHours(-1), now);
        StartDay.SelectedItem = new Day(from.Date); StopDay.SelectedItem = new Day(to.Date);
        StartTime.Text = from.ToString("HH:mm"); StopTime.Text = to.ToString("HH:mm");
    }
    void SendCorrection(object sender, RoutedEventArgs e) {
        long? At(ComboBox day, TextBox time) => day.SelectedItem is Day d && TimeOnly.TryParseExact(time.Text.Trim(), ["H:mm", "HH:mm"], CultureInfo.InvariantCulture, DateTimeStyles.None, out var t) ? tracker.Utc(d.Date + t.ToTimeSpan()) : null;
        var from = At(StartDay, StartTime); var to = At(StopDay, StopTime); var reason = ReasonBox.Text.Trim();
        var problem = from == null || to == null ? "Write both times like 09:30." : to <= from ? "The stop time must be after the start time." : to > tracker.Now ? "The stop time is in the future." : to - from > 24 * 3_600_000L ? "One request can be 24 hours at most." : reason.Length < 3 ? "Write a short reason." : "";
        Say(CorrectionError, problem);
        if (problem != "") return;
        tracker.RequestCorrection((SessionBox.SelectedItem as Choice)?.Session?.Id, from!.Value, to!.Value, reason);
        correcting = false;
        Draw();
        Scroller.ScrollToTop();
    }
    async Task LoadRequests() {
        RequestList.Children.Clear();
        RequestList.Children.Add(Small("Loading"));
        var rows = await tracker.Corrections();
        RequestList.Children.Clear();
        if (rows == null || rows.Count == 0) { RequestList.Children.Add(Small(rows == null ? "Your requests show here when you are online." : "No requests yet.")); return; }
        foreach (var r in rows) RequestList.Children.Add(Row($"{When(r.StartedAt)} to {tracker.Local(r.StoppedAt):HH:mm}", r.Answer, r.Status switch { "APPROVED" => "Approved", "REJECTED" => "Refused", _ => "Waiting" }));
    }

    // ---- Windows ----

    [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size, Time; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    /// <summary>Milliseconds since the last mouse or keyboard use. Only the time, never which key.</summary>
    static long Inactive() {
        var info = new LastInput { Size = 8 };
        return GetLastInputInfo(ref info) ? unchecked((uint)Environment.TickCount - info.Time) : 0;
    }
    void PaintTitleBar() {
        var dark = ((SolidColorBrush)FindResource("Page")).Color.R < 128 ? 1 : 0;
        DwmSetWindowAttribute(new WindowInteropHelper(this).Handle, 20, ref dark, sizeof(int)); // DWMWA_USE_IMMERSIVE_DARK_MODE
    }
}
