namespace Shop;

public record CartLine(Product Product, int Quantity);

public class Cart
{
    private readonly List<CartLine> _lines = [];

    public IReadOnlyList<CartLine> Lines => _lines;

    public void Add(Product product, int quantity = 1)
    {
        _lines.Add(new CartLine(product, quantity));
    }
}
