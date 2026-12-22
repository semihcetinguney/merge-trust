namespace Shop;

public class Stock(int available)
{
    public int Available { get; private set; } = available;
    public int Reserved { get; private set; }
    public int Sold { get; private set; }

    public void Reserve(int quantity)
    {
        Available -= quantity;
        Reserved += quantity;
    }

    /// <summary>The customer pays for reserved items.</summary>
    public void Sell(int quantity)
    {
        Reserved -= quantity;
        Sold += quantity;
    }

    /// <summary>The customer no longer wants the reserved items.</summary>
    public void Cancel(int quantity)
    {
        Reserved -= quantity;
    }

    /// <summary>The customer sends sold items back.</summary>
    public void Return(int quantity)
    {
        Sold -= quantity;
        Available += quantity;
    }
}
