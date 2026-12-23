namespace Shop;

public class GiftCard(decimal balance, DateOnly validUntil)
{
    public decimal Balance { get; private set; } = balance;

    public void Pay(decimal amount, DateOnly today)
    {
        if (IsExpired(today)) return;
        if (amount > Balance) throw new InvalidOperationException("The balance is too low.");

        Balance -= amount;
    }

    public bool IsExpired(DateOnly today) => today > validUntil;
}
