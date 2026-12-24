using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PhoneBox.Agent;

/// <summary>
/// Real-time 3-Way Unified Sync Bridge: PhoneBox (8765/8766) <-> Omni Assistant (38421) <-> G-Helper Omni Edition (38422).
/// - Receives instant inbound pushes from Omni & G-Helper at POST /api/ghelper/inbound and broadcasts them over SSE to the phone.
/// - Pushes phone edits (fan mode, battery limit, refresh rate, OLED care, visual mode, Fn lock, touchpad, awake, PC Boost, etc.)
///   to BOTH Omni and G-Helper so all three apps stay 100% synchronized in real time.
/// </summary>
public sealed class GHelperSyncBridge
{
    public const string OmniBaseUrl = "http://127.0.0.1:38421";
    public const string GHelperBaseUrl = "http://127.0.0.1:38422";

    private readonly string _omniBase;
    private readonly string _ghelperBase;
    private readonly HttpClient _http;
    private readonly HttpClient _actionHttp;
    private readonly ILogger<GHelperSyncBridge> _log;
    private readonly Lock _lock = new();
    private JsonObject? _lastUnified;
    private bool _omniOnline;
    private bool _ghelperOnline;

    public GHelperSyncBridge(ILogger<GHelperSyncBridge> log, string? omniBase = null, string? ghelperBase = null)
    {
        _log = log;
        _omniBase = (omniBase ?? OmniBaseUrl).TrimEnd('/');
        _ghelperBase = (ghelperBase ?? GHelperBaseUrl).TrimEnd('/');
        _http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(900) };
        _actionHttp = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
    }

    /// <summary>Parses flat query parameters (from Android WebView transport) into a UnifiedSyncPatch JSON object.</summary>
    public static JsonObject ParsePatchFromQuery(IQueryCollection query)
    {
        var patch = new JsonObject { ["source"] = "phonebox" };
        JsonObject? myasus = null;
        JsonObject EnsureMyAsus() => myasus ??= (JsonObject)(patch["myasus"] = new JsonObject());

        foreach (var kv in query)
        {
            var key = kv.Key;
            var raw = kv.Value.ToString().Trim();
            if (string.IsNullOrEmpty(raw)) continue;

            if (key.StartsWith("myasus.", StringComparison.OrdinalIgnoreCase))
            {
                var sub = key[7..];
                var m = EnsureMyAsus();
                if (sub.Equals("oledFlickerFreeDimming", StringComparison.OrdinalIgnoreCase) || sub.Equals("kbdBacklightTimeoutMinutes", StringComparison.OrdinalIgnoreCase))
                {
                    if (int.TryParse(raw, out var n)) m[sub] = n;
                }
                else if (bool.TryParse(raw, out var b))
                {
                    m[sub] = b;
                }
                else
                {
                    m[sub] = raw;
                }
                continue;
            }

            switch (key)
            {
                case "controlMode":
                case "fanMode":
                case "batteryMode":
                    patch[key] = raw.ToLowerInvariant();
                    break;
                case "batteryLimit":
                case "refreshRateHz":
                case "brightness":
                case "keyboard":
                    if (int.TryParse(raw, out var iv)) patch[key] = iv;
                    break;
                case "autoRefreshRate":
                case "awakeEnabled":
                    if (bool.TryParse(raw, out var bv)) patch[key] = bv;
                    break;
            }
        }
        return patch;
    }

    public async Task<JsonObject> GetSnapshotAsync(AsusControl asus, CancellationToken ct = default)
    {
        var omniTask = FetchJsonAsync(_omniBase + "/state", ct);
        var ghTask = FetchJsonAsync(_ghelperBase + "/state", ct);
        await Task.WhenAll(omniTask, ghTask);

        var omniState = omniTask.Result;
        var ghState = ghTask.Result;
        var primary = omniState ?? ghState;

        lock (_lock)
        {
            _omniOnline = omniState is not null;
            _ghelperOnline = ghState is not null;
            if (primary is not null)
                _lastUnified = (JsonObject)primary.DeepClone();
        }

        return BuildEnvelope(asus, primary);
    }

    public async Task<(bool Ok, string? Error, JsonObject State)> ApplyPatchAsync(
        JsonObject patch,
        AsusControl asus,
        PushStore push,
        CancellationToken ct = default)
    {
        patch["source"] = "phonebox";

        // Handle local-only hardware controls (screen brightness & keyboard backlight level 0..3) directly via AsusControl
        if (patch.TryGetPropertyValue("brightness", out var brNode) && brNode is not null && int.TryParse(brNode.ToString(), out var brVal))
        {
            asus.SetBrightness(brVal);
            patch.Remove("brightness");
        }
        if (patch.TryGetPropertyValue("keyboard", out var kbNode) && kbNode is not null && int.TryParse(kbNode.ToString(), out var kbVal))
        {
            asus.SetKeyboardBacklight(kbVal);
            patch.Remove("keyboard");
        }

        // Keep batteryMode consistent whenever batteryLimit is sent
        if (patch.TryGetPropertyValue("batteryLimit", out var limNode) && limNode is not null && int.TryParse(limNode.ToString(), out var lim))
        {
            if (!patch.ContainsKey("batteryMode"))
                patch["batteryMode"] = lim <= 65 ? "lifespan" : lim <= 85 ? "balanced" : "full";
        }

        // Only forward if there are actual sync fields beyond "source"
        JsonObject? synced = null;
        if (patch.Count > 1)
        {
            var json = patch.ToJsonString();
            // Send to Omni first (Omni fans out to G-Helper automatically); if Omni is offline, send directly to G-Helper
            synced = await PostJsonAsync(_omniBase + "/sync", json, ct);
            if (synced is not null)
            {
                lock (_lock) { _omniOnline = true; _lastUnified = (JsonObject)synced.DeepClone(); }
            }
            else
            {
                var ghSynced = await PostJsonAsync(_ghelperBase + "/sync", json, ct);
                if (ghSynced is not null)
                {
                    synced = ghSynced;
                    lock (_lock) { _omniOnline = false; _ghelperOnline = true; _lastUnified = (JsonObject)ghSynced.DeepClone(); }
                }
                else
                {
                    // Fallback to direct PhoneBox AsusControl if neither Omni nor G-Helper is running
                    ApplyLocalFallback(patch, asus);
                }
            }
        }

        var full = await GetSnapshotAsync(asus, ct);
        EmitToPhones(push, full);
        return (true, null, full);
    }

    public async Task<(bool Ok, string Message, JsonObject State)> RunActionAsync(
        string action,
        AsusControl asus,
        PushStore push,
        CancellationToken ct = default)
    {
        var act = (action ?? "").Trim();
        if (string.IsNullOrEmpty(act))
            return (false, "Action kosong.", await GetSnapshotAsync(asus, ct));

        var payload = JsonSerializer.Serialize(new { action = act });
        string? msg = null;
        var ok = false;

        foreach (var target in new[] { _omniBase + "/action", _ghelperBase + "/action" })
        {
            try
            {
                using var content = new StringContent(payload, Encoding.UTF8, "application/json");
                using var resp = await _actionHttp.PostAsync(target, content, ct);
                if (!resp.IsSuccessStatusCode) continue;
                var body = await resp.Content.ReadAsStringAsync(ct);
                using var doc = JsonDocument.Parse(body);
                msg = doc.RootElement.TryGetProperty("message", out var m) ? m.GetString() : "Selesai";
                ok = true;
                break;
            }
            catch { }
        }

        var state = await GetSnapshotAsync(asus, ct);
        if (ok) EmitToPhones(push, state);
        return (ok, msg ?? "Omni / G-Helper belum aktif di laptop.", state);
    }

    /// <summary>Called when Omni or G-Helper pushes an instant change to POST /api/ghelper/inbound.</summary>
    public void OnInboundSync(JsonObject incoming, AsusControl asus, PushStore push)
    {
        var src = incoming["source"]?.ToString() ?? "";
        lock (_lock)
        {
            if (src.Equals("omni", StringComparison.OrdinalIgnoreCase)) _omniOnline = true;
            if (src.Equals("ghelper", StringComparison.OrdinalIgnoreCase)) _ghelperOnline = true;
            _lastUnified = (JsonObject)incoming.DeepClone();
        }
        var env = BuildEnvelope(asus, incoming);
        EmitToPhones(push, env);
        _log.LogDebug("GHelperSyncBridge: inbound live sync from {Source}", src);
    }

    /// <summary>Called by /api/asus/* endpoints so legacy MyASUS actions also mirror into Omni & G-Helper.</summary>
    public void MirrorFromAsusControl(object patchObj)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                var node = JsonSerializer.SerializeToNode(patchObj)?.AsObject();
                if (node is null) return;
                node["source"] = "phonebox";
                var json = node.ToJsonString();
                var res = await PostJsonAsync(_omniBase + "/sync", json, CancellationToken.None);
                if (res is null)
                    await PostJsonAsync(_ghelperBase + "/sync", json, CancellationToken.None);
            }
            catch { }
        });
    }

    private JsonObject BuildEnvelope(AsusControl asus, JsonObject? unified)
    {
        var hw = asus.Snapshot();
        JsonObject? cached;
        bool omniOn, ghOn;
        lock (_lock)
        {
            cached = unified is not null ? (JsonObject)unified.DeepClone() : (_lastUnified is not null ? (JsonObject)_lastUnified.DeepClone() : null);
            omniOn = _omniOnline;
            ghOn = _ghelperOnline;
        }

        var fanMode = cached?["fanMode"]?.ToString() ?? hw.Fan.Mode;
        var batLimit = cached?["batteryLimit"]?.GetValue<int?>() ?? hw.Battery.Limit;
        var batMode = cached?["batteryMode"]?.ToString() ?? (batLimit <= 65 ? "lifespan" : batLimit <= 85 ? "balanced" : "full");
        var hz = cached?["refreshRateHz"]?.GetValue<int?>() ?? hw.Display.CurrentHz;
        var autoHz = cached?["autoRefreshRate"]?.GetValue<bool?>() ?? hw.Display.Adaptive;
        var ctrlMode = cached?["controlMode"]?.ToString() ?? "auto";
        var awake = cached?["awakeEnabled"]?.GetValue<bool?>() ?? false;
        var aiCam = cached?["aiCameraRunning"]?.GetValue<bool?>() ?? false;
        var myasus = cached?["myasus"] is JsonObject m ? (JsonObject)m.DeepClone() : new JsonObject();

        return new JsonObject
        {
            ["synced"] = new JsonObject
            {
                ["phonebox"] = true,
                ["omni"] = omniOn,
                ["ghelper"] = ghOn,
            },
            ["controlMode"] = ctrlMode,
            ["fanMode"] = fanMode,
            ["batteryMode"] = batMode,
            ["batteryLimit"] = batLimit,
            ["refreshRateHz"] = hz,
            ["autoRefreshRate"] = autoHz,
            ["awakeEnabled"] = awake,
            ["aiCameraRunning"] = aiCam,
            ["myasus"] = myasus,
            ["lastBoost"] = cached?["lastBoost"]?.DeepClone(),
            ["hardware"] = JsonSerializer.SerializeToNode(hw, ConfigStore.WriteOpts),
        };
    }

    private static void ApplyLocalFallback(JsonObject patch, AsusControl asus)
    {
        if (patch["fanMode"]?.ToString() is { Length: > 0 } fm) asus.SetFanProfile(fm);
        if (patch["batteryLimit"]?.GetValue<int?>() is { } bl) asus.SetBatteryLimit(bl);
        if (patch["autoRefreshRate"]?.GetValue<bool?>() is true) asus.SetAdaptiveRefresh(true);
        else if (patch["refreshRateHz"]?.GetValue<int?>() is { } hz) asus.SetRefreshRate(hz.ToString());
    }

    private static void EmitToPhones(PushStore push, JsonObject state)
    {
        try
        {
            var el = JsonSerializer.SerializeToElement(state);
            push.Emit("ghelper", el);
            StateSignal.Poke();
        }
        catch { }
    }

    private async Task<JsonObject?> FetchJsonAsync(string url, CancellationToken ct)
    {
        try
        {
            using var resp = await _http.GetAsync(url, ct);
            if (!resp.IsSuccessStatusCode) return null;
            var txt = await resp.Content.ReadAsStringAsync(ct);
            return JsonNode.Parse(txt)?.AsObject();
        }
        catch { return null; }
    }

    private async Task<JsonObject?> PostJsonAsync(string url, string json, CancellationToken ct)
    {
        try
        {
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var resp = await _http.PostAsync(url, content, ct);
            if (!resp.IsSuccessStatusCode) return null;
            var txt = await resp.Content.ReadAsStringAsync(ct);
            return JsonNode.Parse(txt)?.AsObject();
        }
        catch { return null; }
    }
}
