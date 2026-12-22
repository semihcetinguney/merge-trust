using CartDemo;

namespace CartDemo.Tests;

// Skipped on purpose, so it has no result on either version.
public class MergeTrustDoesNotRun
{
    [Fact(Skip = "Skipped on purpose")]
    public void Total_with_discount()
    {
        var cart = new Cart { DiscountPercent = 10 };
        cart.Add("Desk", 100m);

        Assert.Equal(90m, cart.Total());
    }
}
