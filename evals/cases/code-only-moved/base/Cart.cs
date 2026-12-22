namespace Shop;

public class Cart
{
    private readonly List<Product> _items = [];

    /// <summary>Discount on the whole cart, from 0 to 100.</summary>
    public decimal DiscountPercent { get; set; }

    public void Add(Product product) => _items.Add(product);

    public decimal Total() => _items.Sum(item => item.Price) * (100 - DiscountPercent) / 100;
}
