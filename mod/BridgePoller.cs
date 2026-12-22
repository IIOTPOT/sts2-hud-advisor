// STS2 HUD Bridge — main-thread poller.
// Hooks SceneTree.ProcessFrame (Godot signal, runs on the game thread where game objects may be
// read safely). Per frame it only compares a clock value; every ProbeMs it does a cheap check
// (current screen object + run in progress, no allocations); a full snapshot is built:
//   - right away when that check sees a new screen, then fast for BurstMs while the screen fills in;
//   - every FastPollMs on screens where the state moves (combat, decision screens);
//   - every SlowPollMs on static screens (map, menu, rest site, rewards, merchant room…).
// The file is written only when the snapshot content changed (ts/seq/perf do not count), plus a
// keep-alive every KeepAliveMs so the reader can judge freshness by `ts` (HUD: stale after 10 s).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Godot;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;

namespace StsHudBridge;

public static class BridgePoller
{
    private const long ProbeMs = 100;
    private const long FastPollMs = 250;
    private const long SlowPollMs = 1000;
    private const long BurstMs = 1500;
    private const long KeepAliveMs = 2000;
    private const long PerfWindowMs = 60000;

    // Screens whose content changes while they are open (or where advice latency matters).
    private static readonly HashSet<string> FastScreens = new()
    {
        "combat", "card_reward", "card_choice", "relic_choice", "shop", "event", "crystal_sphere",
    };

    private static readonly Stopwatch Clock = Stopwatch.StartNew();
    private static long _lastProbeMs = -ProbeMs;
    private static long _lastPollMs = -SlowPollMs;
    private static long _lastWriteMs = -KeepAliveMs;
    private static long _burstUntilMs;
    private static long _intervalMs = FastPollMs;
    private static object? _lastScreen;
    private static bool _lastInRun;
    private static string? _lastBody;
    private static long _seq;
    private static bool _started;

    // perf counters (exported as the snapshot's "perf" block; cheap: two timestamps per poll).
    private static long _polls, _writes, _unchanged, _screenChanges;
    private static double _buildMsAvg, _jsonMsAvg, _buildMsMax, _buildMsMaxPrev;
    private static long _perfWindowStartMs;

    public static void Start()
    {
        if (_started) return;
        if (Engine.GetMainLoop() is not SceneTree tree)
            throw new InvalidOperationException("SceneTree is not available at mod init");
        tree.ProcessFrame += OnFrame;
        _started = true;
        // First write right away so the reader sees the mod is alive on the main menu.
        Poll(Clock.ElapsedMilliseconds, force: true);
    }

    private static void OnFrame()
    {
        var now = Clock.ElapsedMilliseconds;
        if (now - _lastProbeMs < ProbeMs) return;
        _lastProbeMs = now;
        if (ScreenChanged())
        {
            _screenChanges++;
            _burstUntilMs = now + BurstMs;
            Poll(now, force: false);
            return;
        }
        var interval = now < _burstUntilMs ? FastPollMs : _intervalMs;
        if (now - _lastPollMs >= interval) Poll(now, force: false);
    }

    // Reference compare of the current screen object and the run flag: no allocations.
    private static bool ScreenChanged()
    {
        try
        {
            var screen = ActiveScreenContext.Instance.GetCurrentScreen();
            var inRun = RunManager.Instance.IsInProgress;
            if (ReferenceEquals(screen, _lastScreen) && inRun == _lastInRun) return false;
            _lastScreen = screen;
            _lastInRun = inRun;
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static double Ms(long fromTicks, long toTicks) => (toTicks - fromTicks) * 1000.0 / Stopwatch.Frequency;

    private static void Poll(long now, bool force)
    {
        try
        {
            _lastPollMs = now;
            _polls++;
            var t0 = Stopwatch.GetTimestamp();
            var snap = Snapshot.Build();
            var t1 = Stopwatch.GetTimestamp();
            // Serialized once: compared without ts/seq/perf, then wrapped with them for the file.
            var body = JsonSerializer.Serialize(snap, Snapshot.JsonOpts);
            var t2 = Stopwatch.GetTimestamp();
            RecordPerf(now, Ms(t0, t1), Ms(t1, t2));

            _intervalMs = snap.TryGetValue("screenType", out var st) && st is string s && FastScreens.Contains(s)
                ? FastPollMs
                : SlowPollMs;

            if (!force && body == _lastBody && now - _lastWriteMs < KeepAliveMs)
            {
                _unchanged++;
                return;
            }
            _lastBody = body;
            _lastWriteMs = now;
            _writes++;
            StateWriter.Enqueue(Envelope(body, now));
        }
        catch (Exception e)
        {
            // Never propagate into the game loop.
            try { GD.PrintErr($"[{ModEntry.ModId}] poll error: {e.Message}"); } catch { }
        }
    }

    private static void RecordPerf(long now, double buildMs, double jsonMs)
    {
        const double a = 0.2;
        _buildMsAvg = _polls <= 1 ? buildMs : _buildMsAvg + a * (buildMs - _buildMsAvg);
        _jsonMsAvg = _polls <= 1 ? jsonMs : _jsonMsAvg + a * (jsonMs - _jsonMsAvg);
        if (now - _perfWindowStartMs >= PerfWindowMs)
        {
            _buildMsMaxPrev = _buildMsMax;
            _buildMsMax = 0;
            _perfWindowStartMs = now;
        }
        if (buildMs > _buildMsMax) _buildMsMax = buildMs;
    }

    // {"ts":…,"seq":…,"perf":{…}, + the rest of the body (compact JSON object, starts with '{').
    private static string Envelope(string body, long now)
    {
        var inv = CultureInfo.InvariantCulture;
        var sb = new StringBuilder(body.Length + 320);
        sb.Append("{\"ts\":").Append(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString(inv));
        sb.Append(",\"seq\":").Append((++_seq).ToString(inv));
        sb.Append(",\"perf\":{\"intervalMs\":").Append((now < _burstUntilMs ? FastPollMs : _intervalMs).ToString(inv));
        sb.Append(",\"polls\":").Append(_polls.ToString(inv));
        sb.Append(",\"writes\":").Append(_writes.ToString(inv));
        sb.Append(",\"unchanged\":").Append(_unchanged.ToString(inv));
        sb.Append(",\"screenChanges\":").Append(_screenChanges.ToString(inv));
        sb.Append(",\"buildMsAvg\":").Append(_buildMsAvg.ToString("0.###", inv));
        sb.Append(",\"buildMsMax\":").Append(Math.Max(_buildMsMax, _buildMsMaxPrev).ToString("0.###", inv));
        sb.Append(",\"jsonMsAvg\":").Append(_jsonMsAvg.ToString("0.###", inv));
        sb.Append(",\"bytes\":").Append(body.Length.ToString(inv));
        sb.Append(",\"uptimeS\":").Append((now / 1000).ToString(inv));
        sb.Append('}');
        if (body.Length > 2) sb.Append(',').Append(body, 1, body.Length - 1);
        else sb.Append('}');
        return sb.ToString();
    }
}
