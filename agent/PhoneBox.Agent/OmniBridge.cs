using System.Net.Http.Json;
using System.Text;
using System.Text.Json;

namespace PhoneBox.Agent;

/// <summary>
/// Localhost bridge between PhoneBox (phone over Wi-Fi/USB) and Omni Assistant (127.0.0.1:38421).
/// Keeps a compact rolling chat history in memory so multi-turn voice commands stay contextual.
/// </summary>
public sealed class OmniBridge
{
    public const string DefaultBaseUrl = "http://127.0.0.1:38421";

    public sealed record OmniStatus(bool Online, string? Version, string BaseUrl);
    public sealed record OmniTurn(string Role, string Content, long At, string? Provider = null, string[]? Actions = null);

    private readonly string _baseUrl;
    private readonly HttpClient _fastHttp;
    private readonly HttpClient _chatHttp;
    private readonly ILogger<OmniBridge> _log;
    private readonly Lock _lock = new();
    private readonly List<OmniTurn> _history = [];

    public OmniBridge(ILogger<OmniBridge> log, string? baseUrl = null)
    {
        _log = log;
        _baseUrl = (baseUrl ?? DefaultBaseUrl).TrimEnd('/');
        _fastHttp = new HttpClient { Timeout = TimeSpan.FromMilliseconds(1500) };
        _chatHttp = new HttpClient { Timeout = TimeSpan.FromSeconds(55) };
    }

    public OmniTurn[] History()
    {
        lock (_lock) return _history.ToArray();
    }

    public void ClearHistory()
    {
        lock (_lock) _history.Clear();
    }

    public async Task<OmniStatus> StatusAsync(CancellationToken ct = default)
    {
        try
        {
            using var resp = await _fastHttp.GetAsync(_baseUrl + "/health", ct);
            if (!resp.IsSuccessStatusCode) return new OmniStatus(false, null, _baseUrl);
            var json = await resp.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(json);
            var ok = doc.RootElement.TryGetProperty("ok", out var o) && o.GetBoolean();
            var ver = doc.RootElement.TryGetProperty("version", out var v) ? v.GetString() : null;
            return new OmniStatus(ok, ver, _baseUrl);
        }
        catch
        {
            return new OmniStatus(false, null, _baseUrl);
        }
    }

    public async Task<(int StatusCode, object Payload)> ChatAsync(string text, string? mode = null, CancellationToken ct = default)
    {
        var prompt = (text ?? "").Trim();
        if (string.IsNullOrEmpty(prompt))
            return (400, new { ok = false, error = "Perintah suara/teks kosong." });
        if (prompt.Length > 2000) prompt = prompt[..2000];

        // Build rolling context (up to last 6 turns + new prompt)
        var msgs = new List<object>();
        lock (_lock)
        {
            foreach (var h in _history.TakeLast(6))
                msgs.Add(new { role = h.Role, content = h.Content });
        }
        msgs.Add(new { role = "user", content = prompt });

        var reqBody = JsonSerializer.Serialize(new
        {
            text = prompt,
            messages = msgs,
            mode = string.IsNullOrWhiteSpace(mode) ? "general" : mode.Trim(),
            source = "phonebox",
        });

        try
        {
            using var content = new StringContent(reqBody, Encoding.UTF8, "application/json");
            using var resp = await _chatHttp.PostAsync(_baseUrl + "/chat", content, ct);
            var raw = await resp.Content.ReadAsStringAsync(ct);

            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            var ok = root.TryGetProperty("ok", out var okProp) && okProp.GetBoolean();
            var message = root.TryGetProperty("message", out var msgProp) ? msgProp.GetString() ?? "" : "";
            var provider = root.TryGetProperty("provider", out var pProp) ? pProp.GetString() : null;
            var model = root.TryGetProperty("model", out var mProp) ? mProp.GetString() : null;
            var latencyMs = root.TryGetProperty("latencyMs", out var lProp) && lProp.TryGetInt64(out var lm) ? lm : 0;

            string? errMsg = null;
            if (!ok && root.TryGetProperty("error", out var errProp))
            {
                errMsg = errProp.ValueKind == JsonValueKind.Object && errProp.TryGetProperty("message", out var em)
                    ? em.GetString()
                    : errProp.ToString();
            }

            var actions = new List<string>();
            if (root.TryGetProperty("toolActions", out var taProp) && taProp.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in taProp.EnumerateArray())
                {
                    var sum = item.TryGetProperty("summary", out var s) ? s.GetString() : null;
                    var tool = item.TryGetProperty("tool", out var t) ? t.GetString() : null;
                    if (!string.IsNullOrWhiteSpace(sum)) actions.Add(sum);
                    else if (!string.IsNullOrWhiteSpace(tool)) actions.Add(tool);
                }
            }

            if (ok)
            {
                var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                lock (_lock)
                {
                    _history.Add(new OmniTurn("user", prompt, now));
                    _history.Add(new OmniTurn("assistant", message, now + 1, provider, actions.Count > 0 ? actions.ToArray() : null));
                    if (_history.Count > 20) _history.RemoveRange(0, _history.Count - 20);
                }
                _log.LogInformation("OmniBridge: '{Prompt}' -> {Provider} ({Ms}ms, {ActCount} actions)",
                    prompt.Length > 40 ? prompt[..40] + "…" : prompt, provider ?? "local", latencyMs, actions.Count);
            }

            return (ok ? 200 : 400, new
            {
                ok,
                prompt,
                message,
                provider,
                model,
                latencyMs,
                actions = actions.ToArray(),
                error = errMsg,
                history = History(),
            });
        }
        catch (HttpRequestException)
        {
            return (503, new { ok = false, error = "Omni Assistant belum aktif di laptop (port 38421 tidak merespons)." });
        }
        catch (TaskCanceledException)
        {
            return (504, new { ok = false, error = "Omni Assistant terlalu lama merespons." });
        }
        catch (Exception ex)
        {
            _log.LogWarning("OmniBridge chat failed: {Msg}", ex.Message);
            return (500, new { ok = false, error = ex.Message });
        }
    }

    public async Task<(int StatusCode, object Payload)> RunActionAsync(string action, CancellationToken ct = default)
    {
        var act = (action ?? "").Trim();
        if (string.IsNullOrEmpty(act)) return (400, new { ok = false, error = "Missing action." });
        try
        {
            using var content = new StringContent(JsonSerializer.Serialize(new { action = act }), Encoding.UTF8, "application/json");
            using var resp = await _chatHttp.PostAsync(_baseUrl + "/action", content, ct);
            var raw = await resp.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(raw);
            var msg = doc.RootElement.TryGetProperty("message", out var m) ? m.GetString() : "Selesai";
            return (resp.IsSuccessStatusCode ? 200 : 400, new { ok = resp.IsSuccessStatusCode, message = msg });
        }
        catch
        {
            return (503, new { ok = false, error = "Omni Assistant belum aktif di laptop." });
        }
    }
}
