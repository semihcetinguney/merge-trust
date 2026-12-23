namespace Shop;

public record CartLine(Product Product, int Quantity);

public class Cart
{
    private readonly List<CartLine> _lines = [];

    public IReadOnlyList<CartLine> Lines => _lines;

    public void Add(Product product, int quantity = 1)
    {
        var index = _lines.FindIndex(line => line.Product == product);
        if (index < 0)
        {
            _lines.Add(new CartLine(product, quantity));
            return;
        }

        _lines[index] = _lines[index] with { Quantity = _lines[index].Quantity + quantity };
    }
}
