using Shop;

namespace Shop.Tests;

public class MergeTrustFreeShipping
{
    [Fact]
    public void Order_of_exactly_50_ships_for_free()
    {
        Assert.Equal(0m, Shipping.CostFor(50m));
    }
}
