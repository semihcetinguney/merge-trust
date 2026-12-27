using Shop;
using Xunit;

namespace Shop.Tests;

public class MergeTrustLoyaltyPoints
{
    [Fact]
    public void Gives_a_point_for_every_10_euros()
    {
        var cart = new Cart();
        cart.Add(20);

        Assert.Equal(2, cart.LoyaltyPoints());
    }
}
