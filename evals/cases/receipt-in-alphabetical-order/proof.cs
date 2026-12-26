using Shop;

namespace Shop.Tests;

public class MergeTrustReceiptOrder
{
    [Fact]
    public void Receipt_is_in_alphabetical_order()
    {
        var cart = new Cart();
        cart.Add("Pen");
        cart.Add("Desk");
        cart.Add("Lamp");

        Assert.Equal("Desk\nLamp\nPen", cart.Receipt());
    }
}
