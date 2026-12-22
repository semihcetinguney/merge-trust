using CartDemo;

namespace CartDemo.Tests;

// A correct test for the discount bug: with --base 7623940 it fails on base and passes on head.
public class MergeTrustDiscountAppliedOnce
{
    [Fact]
    public void Total_applies_the_discount_once()
    {
        var cart = new Cart { DiscountPercent = 10 };
        cart.Add("Desk", 100m);

        Assert.Equal(90m, cart.Total());
    }
}
