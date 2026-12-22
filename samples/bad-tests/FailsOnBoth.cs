using CartDemo;

namespace CartDemo.Tests;

// The expected total is wrong on purpose: no version returns 50.
public class MergeTrustFailsOnBoth
{
    [Fact]
    public void Total_with_wrong_expected_value()
    {
        var cart = new Cart { DiscountPercent = 10 };
        cart.Add("Desk", 100m);

        Assert.Equal(50m, cart.Total());
    }
}
