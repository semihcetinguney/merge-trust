namespace Shop;

public class Stock(int count)
{
    public int Count { get; private set; } = count;

    public string Message => Count > 0 ? $"{Count} left" : "Sold out";

    public void Take(int quantity) => Count -= quantity;
}
