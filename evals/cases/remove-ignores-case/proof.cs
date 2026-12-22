using Shop;

namespace Shop.Tests;

public class MergeTrustRemoveIgnoresCase
{
    [Fact]
    public void Remove_ignores_case()
    {
        var cart = new Cart();
        cart.Add(new Product("Desk", 100m));

        cart.Remove("dESK");

        Assert.Equal(0, cart.Count);
    }
}
