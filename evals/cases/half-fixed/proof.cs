using Shop;

namespace Shop.Tests;

public class MergeTrustRejectsLowQuantities
{
    [Fact]
    public void Quantities_below_1_are_rejected()
    {
        var cart = new Cart();
        Assert.Throws<ArgumentOutOfRangeException>(() => cart.Add("Pen", 0));

        cart.Add("Desk", 1);
        Assert.Throws<ArgumentOutOfRangeException>(() => cart.ChangeQuantity("Desk", 0));
    }
}
