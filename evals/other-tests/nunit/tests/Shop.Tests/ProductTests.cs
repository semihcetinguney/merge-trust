using Shop;

namespace Shop.Tests;

public class ProductTests
{
    [Test]
    public void Label_starts_with_the_name()
    {
        var product = TestProducts.Pen();

        Assert.That(product.Label, Does.StartWith("Pen"));
    }
}
