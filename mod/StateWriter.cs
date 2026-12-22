// STS2 HUD Bridge — atomic JSON writer.
// Writes user://sts-hud-state.json via tmp file + rename (atomic on APFS), off the main thread.
// Latest snapshot wins; a failed write is swallowed (the observer must never crash the game).

using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Godot;

namespace StsHudBridge;

public static class StateWriter
{
    public const string FileName = "sts-hud-state.json";

    private static readonly object Gate = new();
    private static string? _pending;
    private static bool _writerBusy;

    public static string OutPath { get; private set; } = "";

    public static void Init()
    {
        OutPath = ProjectSettings.GlobalizePath("user://" + FileName);
    }

    // Queue a JSON document for writing. Never blocks the game thread on disk IO.
    public static void Enqueue(string json)
    {
        lock (Gate)
        {
            _pending = json;
            if (_writerBusy) return;
            _writerBusy = true;
        }
        Task.Run(Drain);
    }

    private static void Drain()
    {
        while (true)
        {
            string? json;
            lock (Gate)
            {
                json = _pending;
                _pending = null;
                if (json == null) { _writerBusy = false; return; }
            }
            WriteAtomic(json);
        }
    }

    public static void WriteAtomic(string json)
    {
        try
        {
            if (string.IsNullOrEmpty(OutPath)) return;
            var tmp = OutPath + ".tmp";
            File.WriteAllText(tmp, json);
            File.Move(tmp, OutPath, overwrite: true);
        }
        catch
        {
            // read-only observer: ignore IO failures
        }
    }

    public static void WriteInitError(string message)
    {
        try
        {
            if (string.IsNullOrEmpty(OutPath)) Init();
            var json = System.Text.Json.JsonSerializer.Serialize(new System.Collections.Generic.Dictionary<string, object?>
            {
                ["schema"] = Snapshot.Schema,
                ["ts"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                ["affects_gameplay"] = false,
                ["screenType"] = "error",
                ["inRun"] = false,
                ["debug"] = new[] { "init-error: " + message },
            });
            WriteAtomic(json);
        }
        catch { }
    }
}
