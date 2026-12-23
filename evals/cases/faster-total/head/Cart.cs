namespace Shop;

public class Cart
{
    private readonly List<Product> _items = [];

    public void Add(Product product) => _items.Add(product);

    public decimal Total()
    {
        var total = 0m;
        foreach (var item in _items) total += item.Price;
        return total;
    }
}
