using Shop;

namespace Shop.Tests;

public class MergeTrustEmptyCartAverage
{
    [Fact]
    public void Average_price_of_an_empty_cart_is_zero()
    {
        var cart = new Cart();
        decimal? average = null;

        var exception = Record.Exception(() => average = cart.AveragePrice());

        Assert.Null(exception);
        Assert.Equal(0m, average);
    }
}
