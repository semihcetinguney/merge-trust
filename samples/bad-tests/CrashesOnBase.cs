using CartDemo;

namespace CartDemo.Tests;

// Throws an exception on base instead of failing at an assertion, so it proves nothing.
public class MergeTrustCrashesOnBase
{
    [Fact]
    public void Total_with_discount()
    {
        var cart = new Cart { DiscountPercent = 10 };
        cart.Add("Desk", 100m);

        if (cart.Total() != 90m) throw new InvalidOperationException("Crash on purpose");

        Assert.Equal(90m, cart.Total());
    }
}
