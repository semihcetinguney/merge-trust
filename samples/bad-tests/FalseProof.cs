using CartDemo;

namespace CartDemo.Tests;

public class MergeTrustDiscountNotAppliedTwice
{
    [Fact]
    public void Total_does_not_apply_the_discount_twice()
    {
        var cart = new Cart { DiscountPercent = 10 };
        cart.Add("Desk", 100m);

        Assert.NotEqual(81m, cart.Total());
    }
}
