namespace Shop;

public class Stock(int count)
{
    public int Count { get; private set; } = count;

    public string Message => $"{Count} left";

    public void Take(int quantity) => Count -= quantity;
}
