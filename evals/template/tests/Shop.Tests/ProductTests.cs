using Shop;

namespace Shop.Tests;

public class ProductTests
{
    [Fact]
    public void Label_starts_with_the_name()
    {
        var product = new Product("Pen", 2m);

        Assert.StartsWith("Pen", product.Label);
    }
}
