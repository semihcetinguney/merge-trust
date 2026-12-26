using Shop;

namespace Shop.Tests;

public class MergeTrustLastAdded
{
    [Fact]
    public void Printing_a_receipt_does_not_change_what_was_added_last()
    {
        var cart = new Cart();
        cart.Add("Pen");
        cart.Add("Desk");
        cart.Receipt();

        Assert.Equal("Desk", cart.LastAdded);
    }
}
