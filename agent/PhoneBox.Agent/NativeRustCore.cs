using System.Runtime.InteropServices;

namespace PhoneBox.Agent;

/// <summary>
/// P/Invoke bridge to the zero-GC Native Rust Core DLL (<c>phonebox_native.dll</c>).
/// Gracefully falls back to pure C# on non-Windows platforms or if the DLL is unavailable.
/// </summary>
public static class NativeRustCore
{
    private const string DllName = "phonebox_native.dll";

    [StructLayout(LayoutKind.Sequential)]
    public struct PbSystemMetrics
    {
        public ulong IdleTicks;
        public ulong TotalTicks;
        public ulong MemUsedBytes;
        public ulong MemTotalBytes;
        public ulong UptimeSec;
    }

    private static readonly Lazy<bool> AvailableLazy = new(() =>
    {
        if (!OperatingSystem.IsWindows()) return false;
        try { return pb_version() > 0; }
        catch { return false; }
    });

    /// <summary>True when <c>phonebox_native.dll</c> loaded and answered.</summary>
    public static bool IsAvailable => AvailableLazy.Value;

    public static uint Version
    {
        get
        {
            if (!IsAvailable) return 0;
            try { return pb_version(); } catch { return 0; }
        }
    }

    /// <summary>
    /// Runs the native Rust 2048-pt FFT + 48 log-spaced dB bands + silence fast-gate.
    /// Returns true if Rust handled it (<paramref name="silent"/> is true when audio was below threshold).
    /// </summary>
    public static unsafe bool TryAnalyzeSpectrum(ReadOnlySpan<float> samples, int sampleRate, Span<int> outBands, out bool silent)
    {
        silent = false;
        if (!IsAvailable || samples.Length != SpectrumAnalyzer.FftSize || outBands.IsEmpty) return false;
        try
        {
            fixed (float* sPtr = samples)
            fixed (int* bPtr = outBands)
            {
                var rc = pb_fft_analyze_bands(sPtr, samples.Length, sampleRate, bPtr, outBands.Length);
                if (rc == 0) { silent = true; return true; }
                return rc == 1;
            }
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Single-pass native Win32 Toolhelp32 scan for up to 64 process names (comma-separated, without .exe).
    /// Bit <c>i</c> of <paramref name="mask"/> is set if process name <c>i</c> is running.
    /// </summary>
    public static bool TryScanRunningMask(string namesCsv, out ulong mask)
    {
        mask = 0;
        if (!IsAvailable || string.IsNullOrEmpty(namesCsv)) return false;
        try
        {
            return pb_scan_running_mask(namesCsv, out mask) == 0;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>Reads CPU system times, RAM usage, and uptime via native Win32 Rust struct.</summary>
    public static bool TryReadSystemMetrics(out PbSystemMetrics metrics)
    {
        metrics = default;
        if (!IsAvailable) return false;
        try
        {
            return pb_read_system_metrics(out metrics) == 0;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>Trims unused physical RAM pages of this process back to Windows via <c>K32EmptyWorkingSet</c>.</summary>
    public static bool TrimWorkingSet()
    {
        if (!IsAvailable) return false;
        try { return pb_trim_working_set() == 1; }
        catch { return false; }
    }

    [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
    private static extern uint pb_version();

    [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
    private static extern unsafe int pb_fft_analyze_bands(
        float* samples, int sampleLen, int sampleRate, int* outBands, int bandCount);

    [DllImport(DllName, CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Ansi)]
    private static extern int pb_scan_running_mask(string namesCsv, out ulong outMask);

    [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
    private static extern int pb_read_system_metrics(out PbSystemMetrics outMetrics);

    [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
    private static extern int pb_trim_working_set();
}
