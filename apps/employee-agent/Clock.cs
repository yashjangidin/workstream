namespace Workstream.Agent;

/// <summary>Time that a wrong or changed PC clock cannot move: server time plus the ticks since it was read.</summary>
internal sealed class Clock {
    private readonly Func<long> system, ticks;
    private long anchorTime, anchorTicks;
    public Clock(long offset = 0, Func<long>? system = null, Func<long>? ticks = null) {
        this.system = system ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        this.ticks = ticks ?? (() => Environment.TickCount64); // keeps counting while the PC sleeps
        anchorTime = this.system() + offset;
        anchorTicks = this.ticks();
    }
    public long Now => anchorTime + (ticks() - anchorTicks);
    /// <summary>How far this PC's clock is behind. Saved, so the next start is right before the first contact.</summary>
    public long Offset => Now - system();
    public void Align(long serverTime) {
        if (Math.Abs(serverTime - Now) < 3000) return; // travel time of the reply
        anchorTime = serverTime;
        anchorTicks = ticks();
    }
}
