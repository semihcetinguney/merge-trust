using Shop;

namespace Shop.Tests;

public class MergeTrustMergesDuplicates
{
    [Fact]
    public void Adding_a_product_twice_adds_up_the_quantity()
    {
        var pen = new Product("Pen", 2m);
        var cart = new Cart();
        cart.Add(pen, 2);
        cart.Add(pen, 3);

        var line = Assert.Single(cart.Lines);
        Assert.Equal(5, line.Quantity);
    }
}
