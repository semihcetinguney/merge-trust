using Shop;

namespace Shop.Tests;

public class MergeTrustStockBelowZero
{
    [Fact]
    public void Stock_stops_at_zero()
    {
        var stock = new Stock(3);

        stock.Take(5);

        Assert.Equal(0, stock.Count);
    }
}
