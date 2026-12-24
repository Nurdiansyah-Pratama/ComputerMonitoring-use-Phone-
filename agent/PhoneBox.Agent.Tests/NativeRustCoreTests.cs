using Xunit;

namespace PhoneBox.Agent.Tests;

public class NativeRustCoreTests
{
    [Fact]
    public void RustCore_Loads_OnWindows_AndReportsVersion()
    {
        if (!OperatingSystem.IsWindows()) return;
        Assert.True(NativeRustCore.IsAvailable, "phonebox_native.dll should load on Windows");
        Assert.True(NativeRustCore.Version >= 100);
    }

    [Fact]
    public void RustFft_SilenceFastPath_ReturnsZeroes()
    {
        if (!NativeRustCore.IsAvailable) return;
        var samples = new float[SpectrumAnalyzer.FftSize];
        var bands = new int[SpectrumAnalyzer.Bands];
        var ok = NativeRustCore.TryAnalyzeSpectrum(samples, 48000, bands, out var silent);
        Assert.True(ok);
        Assert.True(silent);
        Assert.All(bands, b => Assert.Equal(0, b));
    }

    [Fact]
    public void RustFft_1kHzSineWave_ProducesStrongMidBandPeak()
    {
        if (!NativeRustCore.IsAvailable) return;
        const int sr = 48000;
        var samples = new float[SpectrumAnalyzer.FftSize];
        for (var i = 0; i < samples.Length; i++)
            samples[i] = 0.5f * MathF.Sin(2f * MathF.PI * 1000f * i / sr);

        var bands = new int[SpectrumAnalyzer.Bands];
        var ok = NativeRustCore.TryAnalyzeSpectrum(samples, sr, bands, out var silent);
        Assert.True(ok);
        Assert.False(silent);
        Assert.True(bands.Max() >= 80, $"Expected strong peak >= 80, got {bands.Max()}");
    }

    [Fact]
    public void RustProcessScan_DetectsRunningWindowsProcess()
    {
        if (!NativeRustCore.IsAvailable) return;
        var selfName = System.Diagnostics.Process.GetCurrentProcess().ProcessName;
        var ok = NativeRustCore.TryScanRunningMask($"nonexistent_xyz_123,{selfName},explorer", out var mask);
        Assert.True(ok);
        Assert.Equal(0UL, mask & 1UL);       // nonexistent_xyz_123 is NOT running
        Assert.NotEqual(0UL, mask & (1UL << 1)); // current test host IS running
    }

    [Fact]
    public void RustSystemMetrics_ReturnsValidMemoryAndUptime()
    {
        if (!NativeRustCore.IsAvailable) return;
        var ok = NativeRustCore.TryReadSystemMetrics(out var m);
        Assert.True(ok);
        Assert.True(m.MemTotalBytes > 1024UL * 1024 * 512);
        Assert.True(m.MemUsedBytes > 0 && m.MemUsedBytes <= m.MemTotalBytes);
        Assert.True(m.UptimeSec > 0);
    }

    [Fact]
    public void RustTrimWorkingSet_Succeeds()
    {
        if (!NativeRustCore.IsAvailable) return;
        Assert.True(NativeRustCore.TrimWorkingSet());
    }
}
