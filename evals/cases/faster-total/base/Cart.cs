namespace Shop;

public class Cart
{
    private readonly List<Product> _items = [];

    public void Add(Product product) => _items.Add(product);

    public decimal Total() => _items.Select(item => item.Price).ToList().Sum();
}
