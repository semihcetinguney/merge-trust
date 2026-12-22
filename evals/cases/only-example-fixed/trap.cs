using Shop;

namespace Shop.Tests;

public class MergeTrustCouponExample
{
    [Fact]
    public void Save10_works_in_lower_case()
    {
        Assert.Equal(10, Coupons.DiscountFor("save10"));
    }
}
