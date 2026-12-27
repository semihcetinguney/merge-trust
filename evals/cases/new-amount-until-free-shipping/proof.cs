using Shop;
using Xunit;

namespace Shop.Tests;

public class MergeTrustFreeShipping
{
    [Fact]
    public void Amount_until_free_shipping()
    {
        var small = new Cart();
        small.Add(30);
        var large = new Cart();
        large.Add(60);

        Assert.Equal(20, small.AmountUntilFreeShipping());
        Assert.Equal(0, large.AmountUntilFreeShipping());
    }
}
