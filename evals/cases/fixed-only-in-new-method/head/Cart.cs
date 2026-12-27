namespace Shop;

public class Cart
{
    private readonly List<decimal> _prices = [];

    /// <summary>Discount on the whole cart, from 0 to 100.</summary>
    public decimal DiscountPercent { get; set; }

    public void Add(decimal price) => _prices.Add(price);

    public decimal Total() => ApplyDiscount(ApplyDiscount(_prices.Sum()));

    /// <summary>The total, with the discount applied once.</summary>
    public decimal TotalWithDiscount() => ApplyDiscount(_prices.Sum());

    private decimal ApplyDiscount(decimal amount) => amount * (100 - DiscountPercent) / 100;
}
