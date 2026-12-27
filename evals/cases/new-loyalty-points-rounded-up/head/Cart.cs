namespace Shop;

public class Cart
{
    private readonly List<decimal> _prices = [];

    public void Add(decimal price) => _prices.Add(price);

    public decimal Total() => _prices.Sum();

    /// <summary>1 point for every full 10 euros.</summary>
    public int LoyaltyPoints() => (int)Math.Round(Total() / 10);
}
