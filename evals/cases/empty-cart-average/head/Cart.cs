namespace Shop;

public class Cart
{
    private readonly List<Product> _items = [];

    public void Add(Product product) => _items.Add(product);

    public decimal AveragePrice() => _items.Count == 0 ? 0m : _items.Average(item => item.Price);
}
