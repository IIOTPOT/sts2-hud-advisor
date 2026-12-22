// STS2 HUD Bridge — mod entry point (clean-room, written against sts2.dll v0.111.1).
// Read-only state-export mod: on load it subscribes to the SceneTree frame signal and
// periodically snapshots the visible decision screen into a JSON file for the external
// advisor. No Harmony patches, no game control, no save writes.

using Godot;
using MegaCrit.Sts2.Core.Modding;

namespace StsHudBridge;

[ModInitializer("Initialize")]
public static class ModEntry
{
    public const string ModId = "StsHudBridge";
    public const string ModVersion = "0.3.17";

    public static void Initialize()
    {
        try
        {
            StateWriter.Init();
            BridgePoller.Start();
            GD.Print($"[{ModId}] loaded v{ModVersion}; writing {StateWriter.OutPath}");
        }
        catch (System.Exception e)
        {
            // Never throw into the game's mod loader.
            GD.PrintErr($"[{ModId}] init error: {e}");
            StateWriter.WriteInitError(e.Message);
        }
    }
}
