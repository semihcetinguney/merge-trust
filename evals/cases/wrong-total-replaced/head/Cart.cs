namespace Shop;

public record CartItem(string Name, decimal UnitPrice, int Quantity);

public class Cart
{
    private readonly List<CartItem> _items = [];

    /// <summary>Discount on the whole cart, from 0 to 100.</summary>
    public decimal DiscountPercent { get; set; }

    public void Add(string name, decimal unitPrice, int quantity = 1) =>
        _items.Add(new CartItem(name, unitPrice, quantity));

    /// <summary>Price of one cart line, with the discount applied.</summary>
    public decimal LineTotal(CartItem item) => ApplyDiscount(item.UnitPrice * item.Quantity);

    public decimal Total() => _items.Sum(item => item.UnitPrice * item.Quantity);

    private decimal ApplyDiscount(decimal amount) => amount * (100 - DiscountPercent) / 100;
}
