using Shop;

namespace Shop.Tests;

public class MergeTrustTaxRounding
{
    [Fact]
    public void Half_a_cent_is_rounded_up()
    {
        var pen = TestProducts.Pen(price: 1.25m);

        Assert.Equal(0.13m, TaxCalculator.TaxOn(pen, 10));
    }
}
