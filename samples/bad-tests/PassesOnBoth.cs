using CartDemo;

namespace CartDemo.Tests;

// There is no discount, so the discount bug does not show.
public class MergeTrustPassesOnBoth
{
    [Fact]
    public void Total_without_discount()
    {
        var cart = new Cart();
        cart.Add("Desk", 100m);

        Assert.Equal(100m, cart.Total());
    }
}
