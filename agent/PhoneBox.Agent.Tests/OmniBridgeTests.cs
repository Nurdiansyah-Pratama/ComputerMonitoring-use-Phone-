using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using PhoneBox.Agent;
using Xunit;

namespace PhoneBox.Agent.Tests;

public sealed class OmniBridgeTests
{
    [Fact]
    public void Lan_AllowsOmniEndpointsOverWifi()
    {
        Assert.True(Lan.AllowedOverLan(new PathString("/api/omni/status")));
        Assert.True(Lan.AllowedOverLan(new PathString("/api/omni/chat")));
        Assert.True(Lan.AllowedOverLan(new PathString("/api/omni/history")));
        Assert.True(Lan.AllowedOverLan(new PathString("/api/omni/clear")));
        Assert.True(Lan.AllowedOverLan(new PathString("/api/omni/action")));
    }

    [Fact]
    public async Task ChatAsync_RejectsEmptyPrompt()
    {
        var bridge = new OmniBridge(NullLogger<OmniBridge>.Instance, "http://127.0.0.1:1");
        var (code, _) = await bridge.ChatAsync("   ");
        Assert.Equal(400, code);
        Assert.Empty(bridge.History());
    }
}
