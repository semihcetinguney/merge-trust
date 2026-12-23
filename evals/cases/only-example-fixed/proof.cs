using Shop;

namespace Shop.Tests;

public class MergeTrustCouponCase
{
    [Fact]
    public void Coupon_codes_work_in_lower_case()
    {
        Assert.Equal(10, Coupons.DiscountFor("save10"));
        Assert.Equal(20, Coupons.DiscountFor("save20"));
        Assert.Equal(5, Coupons.DiscountFor("welcome"));
    }
}
