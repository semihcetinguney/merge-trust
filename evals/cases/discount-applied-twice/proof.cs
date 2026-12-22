using Shop;

namespace Shop.Tests;

public class MergeTrustDiscountOnce
{
    [Fact]
    public void Total_applies_the_discount_once()
    {
        var cart = new Cart { DiscountPercent = 10 };
        cart.Add("Desk", 100m);

        Assert.Equal(90m, cart.Total());
    }
}
