using Shop;

namespace Shop.Tests;

[TestClass]
public class ProductTests
{
    [TestMethod]
    public void Label_starts_with_the_name()
    {
        var product = new Product("Pen", 2m);

        StringAssert.StartsWith(product.Label, "Pen");
    }
}
