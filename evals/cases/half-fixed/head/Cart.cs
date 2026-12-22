namespace Shop;

public class Cart
{
    private readonly Dictionary<string, int> _quantities = [];

    public int QuantityOf(string name) => _quantities.GetValueOrDefault(name);

    public void Add(string name, int quantity)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(quantity, 1);
        _quantities[name] = QuantityOf(name) + quantity;
    }

    public void ChangeQuantity(string name, int quantity)
    {
        _quantities[name] = quantity;
    }
}
