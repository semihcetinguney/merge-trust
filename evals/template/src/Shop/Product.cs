namespace Shop;

public record Product(string Name, decimal Price)
{
    public string Label => $"{Name} ({Price:0.00})";
}
