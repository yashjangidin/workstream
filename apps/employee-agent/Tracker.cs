using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Workstream.Agent;

internal enum Connection { NotPaired, Connecting, Online, Offline }

/// <summary>
/// The timer. It works on this PC alone: start, idle and stop are saved here first and sent when the server answers.
/// One thread only (the window's), so there are no locks.
/// </summary>
internal sealed class Tracker : IDisposable {
    const long GapMilliseconds = 60_000, OfflineAfterMilliseconds = 90_000;
    readonly Store store;
    readonly HttpClient http;
    readonly Clock clock;
    readonly string api;
    bool away, syncing;
    long nextSyncAt, lastContactAt, savedAt, activeWithoutTimer, lastTickAt;
    int failures;

    public Tracker(Store store, string api, HttpMessageHandler? handler = null, Clock? clock = null) {
        this.store = store;
        this.api = api;
        State = store.Load();
        this.clock = clock ?? new Clock(State.ClockOffset);
        http = new HttpClient(handler ?? new SocketsHttpHandler { PooledConnectionLifetime = TimeSpan.FromMinutes(5) }) { Timeout = TimeSpan.FromSeconds(75) }; // a sleeping free server needs about a minute
        Connection = State.Paired ? Connection.Connecting : Connection.NotPaired;
    }

    public State State { get; private set; }
    public Connection Connection { get; private set; }
    public string Notice { get; private set; } = "";
    public bool Running => State.SessionId != null;
    public bool Idle => State.IdleId != null;
    public long Now => clock.Now;
    /// <summary>Something the person should hear about even when the window is closed.</summary>
    public event Action<string>? Alert;

    public long Waiting => store.Waiting();
    public List<LogEntry> RecentLog(int count) => store.RecentLog(count);
    public List<LocalSession> RecentSessions() => store.RecentSessions();

    // ---- time shown on screen ----

    public (long Timer, long Idle) Session() {
        if (!Running) return (0, 0);
        var now = Now;
        return (Math.Max(0, now - State.StartedAt), State.IdleMilliseconds + (Idle ? Math.Max(0, now - State.IdleStartedAt) : 0));
    }
    public (long Timer, long Idle) Today() {
        var midnight = Local(Now).Date;
        var from = Utc(midnight);
        long timer = 0, idle = 0;
        void Add(long start, long stop, long idleMs) {
            var part = stop - Math.Max(from, start);
            if (part <= 0) return;
            timer += part;
            idle += start >= from ? idleMs : Math.Min(part, idleMs); // over midnight: the website has the exact split
        }
        foreach (var s in store.RecentSessions()) Add(s.StartedAt, s.StoppedAt, s.IdleMilliseconds);
        if (Running) Add(State.StartedAt, Now, Session().Idle);
        return (timer, idle);
    }

    TimeZoneInfo Zone { get { try { return TimeZoneInfo.FindSystemTimeZoneById(State.Timezone); } catch (Exception e) when (e is TimeZoneNotFoundException or InvalidTimeZoneException) { return TimeZoneInfo.Local; } } }
    public DateTime Local(long at) => TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeMilliseconds(at), Zone).DateTime;
    public long Utc(DateTime local) {
        local = DateTime.SpecifyKind(local, DateTimeKind.Unspecified);
        while (Zone.IsInvalidTime(local)) local = local.AddMinutes(30); // skipped by daylight saving
        return new DateTimeOffset(local, Zone.GetUtcOffset(local)).ToUnixTimeMilliseconds();
    }
    /// <summary>The first daily stop time after this session began.</summary>
    long StopTimeDue() {
        if (!TimeSpan.TryParse(State.StopTime, out var time)) return long.MaxValue;
        var day = Local(State.StartedAt).Date;
        var due = Utc(day + time);
        return due > State.StartedAt ? due : Utc(day.AddDays(1) + time);
    }

    // ---- start, idle, stop ----

    public void Toggle() { if (!State.Paired) return; if (Running) Stop(Now, "MANUAL"); else Start(); nextSyncAt = 0; }

    void Start() => store.Atomic(() => {
        var now = Now;
        State.SessionId = NewId(); State.StartedAt = State.TimerStateChangedAt = State.LastAliveAt = now;
        State.IdleId = null; State.IdleMilliseconds = 0; State.TimerStopReason = "MANUAL"; State.LastTimerNotice = Notice = ""; activeWithoutTimer = 0;
        store.Enqueue("/v1/device/sessions/start", new { operationId = NewId(), sessionId = State.SessionId, at = now });
        store.Log(now, "Timer started");
        store.Save(State);
    });

    void Stop(long at, string reason) => store.Atomic(() => {
        at = Math.Max(at, State.StartedAt);
        CloseIdle(at);
        store.Enqueue("/v1/device/sessions/stop", new { operationId = NewId(), sessionId = State.SessionId, at, stopReason = reason });
        store.AddSession(new LocalSession(State.SessionId!, State.StartedAt, at, State.IdleMilliseconds));
        var minutes = Math.Max(1, State.AutoStopIdleSeconds / 60);
        store.Log(at, reason == "MANUAL" ? "Timer stopped" : "Timer stopped by itself", reason == "INACTIVITY" ? $"{minutes} min without activity" : reason == "SCHEDULE" ? $"Daily stop time {State.StopTime}" : "");
        State.SessionId = null; State.TimerStateChangedAt = at; State.TimerStopReason = reason; activeWithoutTimer = 0;
        State.LastTimerNotice = reason switch {
            "INACTIVITY" => $"The timer stopped after {minutes} minutes without activity. Start it when you work again.",
            "SCHEDULE" => $"The timer stopped at your company's daily stop time, {State.StopTime}. Start it again if you are still working.",
            _ => "",
        };
        Notice = State.LastTimerNotice;
        store.Save(State);
        if (Notice != "") Alert?.Invoke(Notice);
    });

    void OpenIdle(long at) {
        if (!Running || Idle) return;
        State.IdleId = NewId(); State.IdleStartedAt = Math.Max(State.StartedAt, at);
        store.Atomic(() => { SendIdle(null); store.Save(State); });
    }
    void CloseIdle(long at) {
        if (!Running || !Idle) return;
        at = Math.Max(at, State.IdleStartedAt);
        store.Atomic(() => {
            SendIdle(at);
            State.IdleMilliseconds += at - State.IdleStartedAt; State.IdleId = null; State.IdleStartedAt = 0;
            store.Save(State);
        });
    }
    void SendIdle(long? endedAt) => store.Enqueue("/v1/device/idle", new { operationId = NewId(), sessionId = State.SessionId, idleId = State.IdleId, at = State.IdleStartedAt, endedAt });

    /// <summary>Windows is locked, asleep or showing the screen saver: idle at once, without waiting for the idle limit.</summary>
    public void SetAway(bool value) {
        if (away == value) return;
        away = value;
        if (away) OpenIdle(Now);
    }

    /// <summary>Once a second.</summary>
    public void Tick(long inactiveMilliseconds) {
        var now = Now;
        if (Running) {
            if (State.LastAliveAt > 0 && now - State.LastAliveAt > GapMilliseconds) OpenIdle(State.LastAliveAt);
            if (inactiveMilliseconds >= State.IdleThresholdSeconds * 1000L) OpenIdle(now - inactiveMilliseconds);
            var inactivityDue = Idle ? State.IdleStartedAt + Math.Max(60, State.AutoStopIdleSeconds) * 1000L : long.MaxValue;
            var scheduleDue = StopTimeDue();
            if (now >= Math.Min(inactivityDue, scheduleDue)) { Stop(Math.Min(inactivityDue, scheduleDue), scheduleDue < inactivityDue ? "SCHEDULE" : "INACTIVITY"); nextSyncAt = 0; }
            else if (Idle && !away && inactiveMilliseconds < 1000) CloseIdle(now);
            State.LastAliveAt = now;
            if (now - savedAt >= 10_000) { savedAt = now; store.Save(State); }
        } else if (State.Paired) RemindToStart(now, inactiveMilliseconds);
        lastTickAt = now;
        if (State.Paired && !syncing && now >= nextSyncAt) _ = Sync();
    }

    void RemindToStart(long now, long inactiveMilliseconds) {
        if (State.StartReminderMinutes <= 0 || away || inactiveMilliseconds > 60_000 || !InOfficeHours(now)) return;
        activeWithoutTimer += Math.Clamp(now - lastTickAt, 0, 2000);
        if (activeWithoutTimer < State.StartReminderMinutes * 60_000L) return;
        activeWithoutTimer = 0;
        Alert?.Invoke("Your timer is not running. Start it if you are working.");
    }
    bool InOfficeHours(long now) {
        var local = Local(now);
        if (!State.Workdays.Contains((int)local.DayOfWeek)) return false;
        return (!TimeSpan.TryParse(State.OfficeStart, out var from) || local.TimeOfDay >= from) && (!TimeSpan.TryParse(State.OfficeEnd, out var to) || local.TimeOfDay <= to);
    }

    // ---- server ----

    public async Task<string?> Pair(string setupCode, string version) {
        var credential = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        // A new installation id each time: a removed PC can be connected again with a new code.
        var next = new State { Credential = credential, ClockOffset = State.ClockOffset };
        try {
            var reply = await Send(HttpMethod.Post, "/v1/device/enroll", new { setupCode = setupCode.Trim(), installationId = next.InstallationId, credential, name = Environment.MachineName, agentVersion = version, recoversTime = true }, authorize: false);
            next.DeviceId = reply.GetProperty("deviceId").GetString()!;
            next.EmployeeName = reply.GetProperty("employeeName").GetString()!;
        } catch (HttpRequestException e) when (e.StatusCode != null) { return e.Message; }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException) { return "Could not reach Workstream. Check the internet connection and try again."; }
        State = next;
        store.Reset(State);
        Connection = Connection.Connecting; Notice = "";
        await Sync();
        return null;
    }

    /// <summary>The internet is back: do not wait for the next try.</summary>
    public void RetryNow() { if (failures > 0) nextSyncAt = 0; }

    public async Task Sync() {
        if (syncing || !State.Paired) return;
        syncing = true;
        try {
            while (store.Next() is { } item) await Deliver(item);
            var beat = await Send(HttpMethod.Post, "/v1/device/heartbeat", new {
                agentVersion = Program.Version, timerState = Running ? "RUNNING" : "STOPPED", sessionId = State.SessionId,
                timerStateAt = State.TimerStateChangedAt > 0 ? State.TimerStateChangedAt : Now, stopReason = Running ? null : State.TimerStopReason, recoversTime = true,
            });
            Apply(beat);
            failures = 0; lastContactAt = Now; Connection = Connection.Online;
            nextSyncAt = Now + Math.Max(30, State.HeartbeatSeconds) * 1000L;
        } catch (RemovedException e) { Remove(e.Message); }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException or KeyNotFoundException or InvalidOperationException) {
            // One lost request is normal. Say "offline" only when contact is really gone.
            failures++;
            if (Connection != Connection.Online || Now - lastContactAt > OfflineAfterMilliseconds) Connection = Connection.Offline;
            nextSyncAt = Now + Math.Min(60, 5 << Math.Min(failures - 1, 4)) * 1000L + Random.Shared.Next(3000);
        } finally { syncing = false; }
    }

    async Task Deliver(QueuedEvent item) {
        try { await Send(HttpMethod.Post, item.Path, item.Body); store.Sent(item.Id); }
        catch (HttpRequestException e) when (e.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.NotFound or HttpStatusCode.Conflict) {
            store.SetAside(item.Id, e.Message);
            if (item.Path == "/v1/device/corrections") State.LastTimerNotice = "Your time correction was not accepted. " + e.Message;
            else if (item.Path == "/v1/device/sessions/start" && Running && item.Body.Contains(State.SessionId!)) EndHere(Now, "The timer is already running on another computer. Stop it there, then start it here.");
            Notice = State.LastTimerNotice;
            store.Save(State);
        }
    }

    void Apply(JsonElement beat) {
        if (beat.TryGetProperty("serverTime", out var time)) { clock.Align(time.GetInt64()); State.ClockOffset = clock.Offset; }
        if (beat.TryGetProperty("forceStop", out var stop) && stop.ValueKind == JsonValueKind.Object && Running) EndHere(stop.GetProperty("at").GetInt64(), "The timer stopped here because it was started on another computer.");
        if (beat.TryGetProperty("config", out var c)) {
            string Text(string name) => c.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()! : "";
            State.EmployeeName = Text("employeeName"); State.CompanyName = Text("companyName"); State.Timezone = Text("timezone");
            State.RequiredDailySeconds = c.GetProperty("requiredDailySeconds").GetInt32(); State.IdleThresholdSeconds = c.GetProperty("idleThresholdSeconds").GetInt32();
            State.AutoStopIdleSeconds = c.GetProperty("autoStopIdleSeconds").GetInt32(); State.HeartbeatSeconds = c.GetProperty("heartbeatSeconds").GetInt32();
            State.StopTime = Text("stopTime"); State.OfficeStart = Text("officeStart"); State.OfficeEnd = Text("officeEnd");
            State.StartReminderMinutes = c.GetProperty("startReminderMinutes").GetInt32(); State.Workdays = c.GetProperty("workdays").EnumerateArray().Select(d => d.GetInt32()).ToArray();
        }
        store.Save(State);
    }

    /// <summary>The server already has the end of this session: only close it on this PC.</summary>
    void EndHere(long at, string notice) => store.Atomic(() => {
        at = Math.Max(at, State.StartedAt);
        store.AddSession(new LocalSession(State.SessionId!, State.StartedAt, at, State.IdleMilliseconds));
        store.Log(at, "Timer stopped by Workstream");
        State.SessionId = null; State.IdleId = null; State.TimerStateChangedAt = at; State.TimerStopReason = "MANUAL"; State.LastTimerNotice = Notice = notice;
        store.Save(State);
        Alert?.Invoke(notice);
    });

    void Remove(string reason) {
        State = new State { ClockOffset = State.ClockOffset };
        store.Reset(State);
        Connection = Connection.NotPaired;
        Notice = reason + " Ask your employer for a new setup code.";
        Alert?.Invoke(Notice);
    }

    public void RequestCorrection(string? sessionId, long startedAt, long stoppedAt, string reason) {
        store.Enqueue("/v1/device/corrections", new { operationId = NewId(), sessionId, startedAt, stoppedAt, reason });
        store.Log(Now, "Correction requested");
        Notice = "Request saved. Your recorded time changes when your employer approves it.";
        nextSyncAt = 0;
    }
    /// <summary>The person's last requests with their answers, or null without a connection.</summary>
    public async Task<List<(long StartedAt, long StoppedAt, string Status, string Answer)>?> Corrections() {
        try {
            var reply = await Send(HttpMethod.Get, "/v1/device/corrections", null);
            return reply.GetProperty("corrections").EnumerateArray().Select(c => (c.GetProperty("startedAt").GetInt64(), c.GetProperty("stoppedAt").GetInt64(), c.GetProperty("status").GetString()!, c.GetProperty("answer").GetString() ?? "")).ToList();
        } catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException or RemovedException) { return null; }
    }

    /// <summary>Used by the uninstaller: tell the server this PC is gone.</summary>
    public async Task Unpair() {
        if (!State.Paired) return;
        if (Running) Stop(Now, "MANUAL");
        while (store.Next() is { } item) await Deliver(item);
        await Send(HttpMethod.Delete, "/v1/device/self", null);
    }

    async Task<JsonElement> Send(HttpMethod method, string path, object? body, bool authorize = true) {
        using var request = new HttpRequestMessage(method, api + path);
        if (authorize) request.Headers.Authorization = new AuthenticationHeaderValue("Device", State.DeviceId + "." + State.Credential);
        if (body != null) request.Content = new StringContent(body as string ?? JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
        using var response = await http.SendAsync(request);
        var text = await response.Content.ReadAsStringAsync();
        if (response.IsSuccessStatusCode) return JsonDocument.Parse(text).RootElement.Clone();
        string? message = null, code = null;
        try {
            using var error = JsonDocument.Parse(text);
            if (error.RootElement.ValueKind == JsonValueKind.Object) {
                if (error.RootElement.TryGetProperty("message", out var m)) message = m.GetString();
                if (error.RootElement.TryGetProperty("code", out var c)) code = c.GetString();
            }
        } catch (JsonException) { }
        // Only Workstream itself may remove this PC. A hotel Wi-Fi page or a proxy answering 401 or 403 may not.
        if (authorize && response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden && code is "DEVICE_REVOKED" or "CREDENTIAL_INVALID" or "EMPLOYEE_DELETED" or "EMPLOYEE_DEACTIVATED") throw new RemovedException(message ?? "This computer was removed.");
        throw new HttpRequestException(message ?? "Workstream could not complete this.", null, response.StatusCode);
    }

    static string NewId() => Guid.NewGuid().ToString("N");
    public void Dispose() { store.Save(State); http.Dispose(); store.Dispose(); }

    sealed class RemovedException(string message) : Exception(message);
}
