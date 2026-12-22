using CartDemo;

namespace CartDemo.Tests;

// Use with --base 2932c8a: LineTotal does not exist in that commit.
public class MergeTrustDoesNotCompileOnBase
{
    [Fact]
    public void Line_total_applies_the_discount()
    {
        var cart = new Cart { DiscountPercent = 10 };

        Assert.Equal(90m, cart.LineTotal(new CartItem("Desk", 100m, 1)));
    }
}
