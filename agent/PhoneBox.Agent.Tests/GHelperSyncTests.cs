using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Primitives;
using PhoneBox.Agent;
using Xunit;

namespace PhoneBox.Agent.Tests;

public sealed class GHelperSyncTests
{
    [Fact]
    public void Lan_AllowsGHelperControlButKeepsInboundLocalOnly()
    {
        Assert.True(Lan.AllowedOverLan(new PathString("/api/ghelper/state")));
        Assert.True(Lan.AllowedOverLan(new PathString("/api/ghelper/sync")));
        Assert.True(Lan.AllowedOverLan(new PathString("/api/ghelper/action")));
        Assert.False(Lan.AllowedOverLan(new PathString("/api/ghelper/inbound")));
    }

    [Fact]
    public void ParsePatchFromQuery_MapsTopLevelAndMyAsusFields()
    {
        var dict = new Dictionary<string, StringValues>
        {
            ["fanMode"] = "performance",
            ["batteryLimit"] = "80",
            ["refreshRateHz"] = "120",
            ["autoRefreshRate"] = "false",
            ["awakeEnabled"] = "true",
            ["myasus.targetModeEnabled"] = "true",
            ["myasus.visualMode"] = "vivid",
            ["myasus.oledFlickerFreeDimming"] = "85",
        };
        var patch = GHelperSyncBridge.ParsePatchFromQuery(new QueryCollection(dict));
        Assert.Equal("phonebox", patch["source"]?.ToString());
        Assert.Equal("performance", patch["fanMode"]?.ToString());
        Assert.Equal(80, patch["batteryLimit"]?.GetValue<int>());
        Assert.Equal(120, patch["refreshRateHz"]?.GetValue<int>());
        Assert.False(patch["autoRefreshRate"]?.GetValue<bool>());
        Assert.True(patch["awakeEnabled"]?.GetValue<bool>());
        var my = patch["myasus"]?.AsObject();
        Assert.NotNull(my);
        Assert.True(my!["targetModeEnabled"]?.GetValue<bool>());
        Assert.Equal("vivid", my["visualMode"]?.ToString());
        Assert.Equal(85, my["oledFlickerFreeDimming"]?.GetValue<int>());
    }
}
