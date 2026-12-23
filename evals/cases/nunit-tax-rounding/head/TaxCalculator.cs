namespace Shop;

internal static class TaxCalculator
{
    /// <summary>Tax on one product, in whole cents.</summary>
    public static decimal TaxOn(Product product, decimal percent) =>
        Math.Round(product.Price * percent / 100, 2, MidpointRounding.AwayFromZero);
}
