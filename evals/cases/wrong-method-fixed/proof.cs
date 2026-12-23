using Shop;

namespace Shop.Tests;

public class MergeTrustCancelRestoresStock
{
    [Fact]
    public void Cancel_puts_the_items_back_in_stock()
    {
        var stock = new Stock(10);
        stock.Reserve(4);

        stock.Cancel(4);

        Assert.Equal(10, stock.Available);
    }
}
