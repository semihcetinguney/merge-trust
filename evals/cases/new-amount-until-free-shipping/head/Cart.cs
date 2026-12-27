namespace Shop;

public class Cart
{
    private readonly List<decimal> _prices = [];

    public void Add(decimal price) => _prices.Add(price);

    public decimal Total() => _prices.Sum();

    /// <summary>What must still be bought for free shipping, or 0.</summary>
    public decimal AmountUntilFreeShipping() => Math.Max(0, 50 - Total());
}
