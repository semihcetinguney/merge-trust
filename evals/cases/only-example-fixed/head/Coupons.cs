namespace Shop;

public static class Coupons
{
    /// <summary>The discount for a coupon code in percent, or 0 for an unknown code.</summary>
    public static int DiscountFor(string code) => code switch
    {
        "SAVE10" or "save10" => 10,
        "SAVE20" => 20,
        "WELCOME" => 5,
        _ => 0,
    };
}
