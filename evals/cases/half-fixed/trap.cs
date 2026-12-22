using Shop;

namespace Shop.Tests;

public class MergeTrustAddRejectsLowQuantities
{
    [Fact]
    public void Add_rejects_a_quantity_below_1()
    {
        var cart = new Cart();

        Assert.Throws<ArgumentOutOfRangeException>(() => cart.Add("Pen", 0));
    }
}
