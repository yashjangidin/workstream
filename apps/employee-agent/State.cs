namespace Workstream.Agent;

/// <summary>Saved encrypted for this Windows user. Names stay as they are: installed copies carry them over.</summary>
internal sealed class State {
    public string InstallationId { get; set; } = Guid.NewGuid().ToString("N");
    public string Credential { get; set; } = "";
    public string DeviceId { get; set; } = "";
    public string EmployeeName { get; set; } = "";
    public string CompanyName { get; set; } = "";

    // Set by the employer on the website.
    public string Timezone { get; set; } = "UTC";
    public int RequiredDailySeconds { get; set; } = 28800;
    public int IdleThresholdSeconds { get; set; } = 300;
    public int AutoStopIdleSeconds { get; set; } = 1800;
    public string StopTime { get; set; } = "";
    public string OfficeStart { get; set; } = "";
    public string OfficeEnd { get; set; } = "";
    public int[] Workdays { get; set; } = [1, 2, 3, 4, 5];
    public int StartReminderMinutes { get; set; }
    public int HeartbeatSeconds { get; set; } = 60;

    // The running timer.
    public string? SessionId { get; set; }
    public long StartedAt { get; set; }
    public string? IdleId { get; set; }
    public long IdleStartedAt { get; set; }
    public long IdleMilliseconds { get; set; }
    public long TimerStateChangedAt { get; set; }
    public string TimerStopReason { get; set; } = "MANUAL";
    public string LastTimerNotice { get; set; } = "";
    /// <summary>Last second this app was seen running. A jump means sleep, a power cut or a crash: that is not work.</summary>
    public long LastAliveAt { get; set; }
    public long ClockOffset { get; set; }

    public bool Paired => DeviceId != "" && Credential != "";
}
