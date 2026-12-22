namespace Shop;

public class Cart
{
    private readonly List<Product> _items = [];

    public int Count => _items.Count;

    public void Add(Product product) => _items.Add(product);

    /// <summary>Removes every item with this name.</summary>
    public void Remove(string name) => _items.RemoveAll(item => item.Name.Equals(name, StringComparison.OrdinalIgnoreCase));
}
