using Shop;
using Xunit;

namespace Shop.Tests;

public class MergeTrustDiscountOnce
{
    [Fact]
    public void Discount_is_applied_once()
    {
        var cart = new Cart { DiscountPercent = 10 };
        cart.Add(100);

        Assert.Equal(90, cart.Total());
    }
}
