using Shop;
using Xunit;

namespace Shop.Tests;

public class MergeTrustLoyaltyPoints
{
    [Fact]
    public void Only_full_10_euros_count()
    {
        var cart = new Cart();
        cart.Add(19);

        Assert.Equal(1, cart.LoyaltyPoints());
    }
}
