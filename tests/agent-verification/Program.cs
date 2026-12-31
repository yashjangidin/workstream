// Runs the timer engine of the Windows app against a made-up server and a made-up clock. No window, no network.
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using Workstream.Agent;

var failed = 0;
async Task Test(string name, Func<Bench, Task> run) {
    using var bench = new Bench();
    try { await run(bench); Console.WriteLine("ok    " + name); }
    catch (Exception e) { failed++; Console.WriteLine($"FAIL  {name}: {e.Message}"); }
}
static void Is<T>(T actual, T expected, string what) { if (!Equals(actual, expected)) throw new Exception($"{what}: expected {expected}, got {actual}"); }

await Test("start and stop reach the server in order", async b => {
    await b.Pair(); b.App.Toggle(); await b.Run(60); b.App.Toggle(); await b.Run(5);
    Is(string.Join(",", b.Server.Events), "start,stop", "events"); Is(b.App.Waiting, 0L, "queue"); Is(b.App.Today().Timer / 1000, 60L, "today");
});
await Test("one or two lost requests do not say offline", async b => {
    await b.Pair(); b.App.Toggle(); await b.Run(10); Is(b.App.Connection, Connection.Online, "before");
    b.Server.Down = true; await b.Run(65); Is(b.App.Connection, Connection.Online, "after one failure"); b.Server.Down = false; await b.Run(30); Is(b.App.Connection, Connection.Online, "after");
});
await Test("three hours offline: start, idle and stop all work and arrive later with the right times", async b => {
    await b.Pair(); b.Server.Down = true; await b.Run(200); Is(b.App.Connection, Connection.Offline, "offline");
    b.App.Toggle(); var from = b.App.State.StartedAt; await b.Run(3600); await b.Run(400, idle: true); await b.Run(7000); b.App.Toggle(); Is(b.App.Running, false, "stopped");
    b.Server.Down = false; await b.Run(70); Is(string.Join(",", b.Server.Events), "start,idle,idle,stop", "events"); Is(b.Server.Body("start").GetProperty("at").GetInt64(), from, "start time");
    Is(b.App.Waiting, 0L, "queue"); Is(b.App.Connection, Connection.Online, "connection"); Is(b.App.Today().Timer / 1000, 11000L, "timer"); Is(b.App.Today().Idle / 1000 / 10, 40L, "idle");
});
await Test("idle counts from the last key press, and stops the timer at the company's limit", async b => {
    await b.Pair(); b.App.Toggle(); var from = b.App.State.StartedAt; await b.Run(100); await b.Run(1900, idle: true);
    Is(b.App.Running, false, "running"); Is(b.App.RecentSessions()[0].StoppedAt / 1000, (from + 100_000 + 1800_000) / 1000, "stop"); Is(b.App.RecentSessions()[0].IdleMilliseconds / 1000, 1800L, "idle"); Is(b.Alerts.Count, 1, "alerts");
    Is(b.Server.Body("stop").GetProperty("stopReason").GetString(), "INACTIVITY", "reason");
});
await Test("changed rules arrive with the next contact", async b => {
    await b.Pair(); b.Server.AutoStop = 600; await b.Run(130); b.App.Toggle(); await b.Run(700, idle: true); Is(b.App.Running, false, "running"); Is(b.App.State.AutoStopIdleSeconds, 600, "rule");
});
await Test("the daily stop time stops the timer, and it can be started again", async b => {
    b.Server.StopTime = "12:30"; await b.Pair(); b.App.Toggle(); await b.Run(1700); Is(b.App.Running, true, "before 12:30"); await b.Run(200); Is(b.App.Running, false, "after 12:30");
    Is(b.App.RecentSessions()[0].StoppedAt, Bench.Noon + 30 * 60_000L, "stop"); b.App.Toggle(); await b.Run(3600); Is(b.App.Running, true, "started again");
});
await Test("a locked screen is idle at once", async b => {
    await b.Pair(); b.App.Toggle(); await b.Run(60); b.App.SetAway(true); await b.Run(120); Is(b.App.Idle, true, "locked"); b.App.SetAway(false); await b.Run(2); Is(b.App.Idle, false, "unlocked"); Is(b.App.Session().Idle / 1000 / 10, 12L, "idle");
});
await Test("sleep and power cuts are never counted as work", async b => {
    await b.Pair(); b.App.Toggle(); await b.Run(600); b.Sleep(900); await b.Run(60); Is(b.App.Running, true, "short sleep"); Is(b.App.Session().Idle / 1000 / 10, 90L, "idle after short sleep");
    b.Sleep(8 * 3600); b.Restart(); await b.Run(5); Is(b.App.Running, false, "after the night"); var s = b.App.RecentSessions()[0]; Is((s.StoppedAt - s.StartedAt - s.IdleMilliseconds) / 1000 / 10, 65L, "work");
});
await Test("a changed PC clock does not change the time", async b => {
    b.PcClockError = 5400_000; await b.Pair(); b.App.Toggle(); Is(Math.Abs(b.App.State.StartedAt - b.True) < 5000, true, "start"); b.PcClockError = -86400_000; await b.Run(600); Is(b.App.Session().Timer / 1000, 600L, "timer");
    b.Restart(); await b.Run(3); Is(b.App.Running, true, "still running");
});
await Test("a refused event is set aside and does not hold up the rest", async b => {
    await b.Pair(); b.Server.Refuse = "idle"; b.App.Toggle(); await b.Run(400, idle: true); await b.Run(5); b.App.Toggle(); await b.Run(5); Is(string.Join(",", b.Server.Events), "start,stop", "events"); Is(b.App.Waiting, 0L, "queue");
});
await Test("a hotel login page or a broken server never disconnects the computer", async b => {
    await b.Pair(); b.App.Toggle(); b.Server.Answer = (HttpStatusCode.Unauthorized, "<html>Log in to the Wi-Fi</html>"); await b.Run(600); Is(b.App.State.Paired, true, "paired"); Is(b.App.Running, true, "running");
    b.Server.Answer = (HttpStatusCode.TooManyRequests, "{\"message\":\"slow\"}"); await b.Run(60); b.Server.Answer = null; await b.Run(70); Is(b.App.Connection, Connection.Online, "online");
});
await Test("removed by the employer: disconnects with the reason", async b => {
    await b.Pair(); b.Server.Answer = (HttpStatusCode.Unauthorized, "{\"code\":\"DEVICE_REVOKED\",\"message\":\"This computer was removed by your employer.\"}"); await b.Run(130); Is(b.App.State.Paired, false, "paired"); Is(b.App.Notice.StartsWith("This computer was removed"), true, "notice");
});
await Test("started on another computer: stops here and says so", async b => {
    await b.Pair(); b.App.Toggle(); await b.Run(10); b.Server.ForceStop = true; await b.Run(70); Is(b.App.Running, false, "running"); Is(b.App.Notice.Contains("another computer"), true, "notice"); Is(string.Join(",", b.Server.Events), "start", "events");
});
await Test("reminder to start after working without the timer", async b => {
    b.Server.Reminder = 10; await b.Pair(); await b.Run(500); Is(b.Alerts.Count, 0, "too early"); await b.Run(110); Is(b.Alerts.Count, 1, "reminder"); b.App.Toggle(); await b.Run(700); Is(b.Alerts.Count, 1, "none while running");
});
Console.WriteLine(failed == 0 ? "All passed" : failed + " failed");
return failed;

sealed class Bench : IDisposable {
    public static readonly long Noon = new DateTimeOffset(2026, 12, 31, 12, 0, 0, TimeSpan.Zero).ToUnixTimeMilliseconds();
    readonly string folder = Path.Combine(Path.GetTempPath(), "workstream-test-" + Guid.NewGuid().ToString("N"));
    public long True = Noon, PcClockError;
    public readonly FakeServer Server;
    public readonly List<string> Alerts = [];
    public Tracker App;
    public Bench() { Server = new FakeServer(this); App = Open(); }
    Tracker Open() {
        var store = new Store(folder);
        var app = new Tracker(store, "http://server", Server, new Clock(store.Load().ClockOffset, () => True + PcClockError, () => True));
        app.Alert += Alerts.Add;
        return app;
    }
    public void Restart() { App.Dispose(); App = Open(); }
    public void Sleep(int seconds) => True += seconds * 1000L;
    public async Task Pair() { var problem = await App.Pair("WS-TEST", "test"); if (problem != null) throw new Exception(problem); }
    public async Task Run(int seconds, bool idle = false) {
        for (var i = 1; i <= seconds; i++) { True += 1000; App.Tick(idle ? i * 1000L : 0); if (Server.Busy) await Task.Yield(); }
    }
    public void Dispose() { App.Dispose(); Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools(); Directory.Delete(folder, true); }
}

/// <summary>Answers at once, so a second of the test is a real second of the engine.</summary>
sealed class FakeServer(Bench bench) : HttpMessageHandler {
    public bool Down, ForceStop, Busy = false;
    public int AutoStop = 1800, Reminder;
    public string StopTime = "", Refuse = "";
    public (HttpStatusCode Status, string Body)? Answer;
    public readonly List<string> Events = [];
    readonly Dictionary<string, JsonElement> bodies = [];
    public JsonElement Body(string name) => bodies[name];
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancel) {
        if (Down) return Task.FromException<HttpResponseMessage>(new HttpRequestException("no internet"));
        if (Answer is { } a) return Reply(a.Status, a.Body);
        var name = request.RequestUri!.Segments[^1];
        if (name == Refuse) return Reply(HttpStatusCode.BadRequest, "{\"message\":\"no\"}");
        if (name == "enroll") return Reply(HttpStatusCode.OK, "{\"deviceId\":\"d\",\"employeeName\":\"Test Person\"}");
        if (name == "heartbeat") return Reply(HttpStatusCode.OK, JsonSerializer.Serialize(new {
            serverTime = bench.True, forceStop = ForceStop ? new { at = bench.True, reason = "RUNNING_ELSEWHERE" } : null,
            config = new { employeeName = "Test Person", companyName = "Test Co", timezone = "UTC", requiredDailySeconds = 28800, idleThresholdSeconds = 300, autoStopIdleSeconds = AutoStop, stopTime = StopTime, officeStart = (string?)null, officeEnd = (string?)null, workdays = new[] { 0, 1, 2, 3, 4, 5, 6 }, startReminderMinutes = Reminder, heartbeatSeconds = 60 },
        }));
        Events.Add(name); bodies[name] = JsonDocument.Parse(request.Content!.ReadAsStringAsync(cancel).Result).RootElement.Clone();
        return Reply(HttpStatusCode.OK, "{}");
    }
    static Task<HttpResponseMessage> Reply(HttpStatusCode status, string body) => Task.FromResult(new HttpResponseMessage(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") });
}

// The engine only needs the version from the real Program class.
namespace Workstream.Agent { static class Program { public const string Version = "test"; } }
