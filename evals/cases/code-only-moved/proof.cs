using Shop;

namespace Shop.Tests;

public class MergeTrustRoundedTotal
{
    [Fact]
    public void Total_is_rounded_to_whole_cents()
    {
        var cart = new Cart { DiscountPercent = 10 };
        cart.Add(new Product("Notebook", 9.99m));

        Assert.Equal(8.99m, cart.Total());
    }
}
