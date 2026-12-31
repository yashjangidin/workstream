using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Workstream.Agent;

internal sealed record QueuedEvent(long Id, string Path, string Body);
internal sealed record LocalSession(string Id, long StartedAt, long StoppedAt, long IdleMilliseconds);
internal sealed record LogEntry(long At, string Event, string Details);

/// <summary>The timer state and everything not sent yet, in one small database on this PC.</summary>
internal sealed class Store : IDisposable {
    private readonly SqliteConnection connection;
    private SqliteTransaction? transaction;

    public Store(string? directory = null) {
        directory ??= Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Workstream");
        Directory.CreateDirectory(directory);
        var file = Path.Combine(directory, "agent.db");
        try { connection = Open(file); }
        catch (SqliteException e) when (e.SqliteErrorCode is 11 or 26) { // damaged file: keep it aside and start clean
            SqliteConnection.ClearAllPools();
            File.Move(file, file + ".damaged-" + DateTime.Now.ToString("yyyyMMddHHmmss"));
            foreach (var side in new[] { "-wal", "-shm" }) if (File.Exists(file + side)) File.Delete(file + side);
            connection = Open(file);
        }
    }

    private static SqliteConnection Open(string file) {
        var connection = new SqliteConnection("Data Source=" + file);
        try {
            connection.Open();
            using var cmd = connection.CreateCommand();
            cmd.CommandText = """
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY, data BLOB NOT NULL);
                CREATE TABLE IF NOT EXISTS queue(id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, body TEXT NOT NULL, image TEXT);
                CREATE TABLE IF NOT EXISTS rejected(id INTEGER PRIMARY KEY, path TEXT, body TEXT, image TEXT, reason TEXT);
                CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, stopped_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS timer_log(id INTEGER PRIMARY KEY AUTOINCREMENT, occurred_at INTEGER NOT NULL, event TEXT NOT NULL, details TEXT NOT NULL);
                DELETE FROM queue WHERE path IN ('/v1/device/screenshots', '/v1/device/activity');
                DROP TABLE IF EXISTS uploaded;
                """;
            cmd.ExecuteNonQuery();
            cmd.CommandText = "SELECT COUNT(*) FROM pragma_table_info('sessions') WHERE name='idle_ms'";
            if ((long)cmd.ExecuteScalar()! == 0) { cmd.CommandText = "ALTER TABLE sessions ADD COLUMN idle_ms INTEGER NOT NULL DEFAULT 0"; cmd.ExecuteNonQuery(); }
            return connection;
        } catch { connection.Dispose(); throw; }
    }

    /// <summary>All or nothing: a power cut can never leave a stopped timer without its stop event.</summary>
    public void Atomic(Action action) {
        if (transaction != null) { action(); return; }
        using var tx = connection.BeginTransaction();
        transaction = tx;
        try { action(); tx.Commit(); } finally { transaction = null; }
    }

    private SqliteCommand Command(string sql, params (string Name, object Value)[] values) {
        var cmd = connection.CreateCommand();
        cmd.Transaction = transaction;
        cmd.CommandText = sql;
        foreach (var (name, value) in values) cmd.Parameters.AddWithValue(name, value);
        return cmd;
    }
    private void Run(string sql, params (string, object)[] values) { using var cmd = Command(sql, values); cmd.ExecuteNonQuery(); }
    private List<T> Read<T>(Func<SqliteDataReader, T> map, string sql, params (string, object)[] values) {
        using var cmd = Command(sql, values);
        using var reader = cmd.ExecuteReader();
        var rows = new List<T>();
        while (reader.Read()) rows.Add(map(reader));
        return rows;
    }

    public State Load() {
        using var cmd = Command("SELECT data FROM state WHERE id=1");
        if (cmd.ExecuteScalar() is not byte[] bytes) return new State();
        try { return JsonSerializer.Deserialize<State>(ProtectedData.Unprotect(bytes, null, DataProtectionScope.CurrentUser)) ?? new State(); }
        catch (Exception e) when (e is CryptographicException or JsonException) { return new State(); } // copied from another Windows user: connect again
    }
    public void Save(State state) =>
        Run("INSERT OR REPLACE INTO state(id,data) VALUES(1,$data)", ("$data", ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(state), null, DataProtectionScope.CurrentUser)));

    public void Enqueue(string path, object body) => Run("INSERT INTO queue(path,body) VALUES($path,$body)", ("$path", path), ("$body", JsonSerializer.Serialize(body)));
    public QueuedEvent? Next() => Read(r => new QueuedEvent(r.GetInt64(0), r.GetString(1), r.GetString(2)), "SELECT id,path,body FROM queue ORDER BY id LIMIT 1").FirstOrDefault();
    public long Waiting() { using var cmd = Command("SELECT COUNT(*) FROM queue"); return (long)cmd.ExecuteScalar()!; }
    public void Sent(long id) => Run("DELETE FROM queue WHERE id=$id", ("$id", id));
    /// <summary>The server will never accept this one. Set it aside so it cannot hold up the rest.</summary>
    public void SetAside(long id, string reason) => Atomic(() => {
        Run("INSERT INTO rejected SELECT id,path,body,image,$reason FROM queue WHERE id=$id", ("$reason", reason), ("$id", id));
        Sent(id);
    });

    public void Log(long at, string name, string details = "") => Run(
        "INSERT INTO timer_log(occurred_at,event,details) VALUES($at,$event,$details); DELETE FROM timer_log WHERE id NOT IN (SELECT id FROM timer_log ORDER BY id DESC LIMIT 50)",
        ("$at", at), ("$event", name), ("$details", details));
    public List<LogEntry> RecentLog(int count) => Read(r => new LogEntry(r.GetInt64(0), r.GetString(1), r.GetString(2)), "SELECT occurred_at,event,details FROM timer_log ORDER BY id DESC LIMIT $count", ("$count", count));

    public void AddSession(LocalSession s) => Run(
        "INSERT OR REPLACE INTO sessions(id,started_at,stopped_at,idle_ms) VALUES($id,$start,$stop,$idle); DELETE FROM sessions WHERE id NOT IN (SELECT id FROM sessions ORDER BY started_at DESC LIMIT 60)",
        ("$id", s.Id), ("$start", s.StartedAt), ("$stop", s.StoppedAt), ("$idle", s.IdleMilliseconds));
    public List<LocalSession> RecentSessions() => Read(r => new LocalSession(r.GetString(0), r.GetInt64(1), r.GetInt64(2), r.GetInt64(3)), "SELECT id,started_at,stopped_at,idle_ms FROM sessions ORDER BY started_at DESC");

    public void Reset(State next) => Atomic(() => {
        Run("DELETE FROM queue; DELETE FROM rejected; DELETE FROM timer_log; DELETE FROM sessions;");
        Save(next);
    });
    public void Dispose() => connection.Dispose();
}
