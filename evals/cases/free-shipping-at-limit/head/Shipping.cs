namespace Shop;

public static class Shipping
{
    public const decimal FreeFrom = 50m;
    public const decimal StandardCost = 4.95m;

    public static decimal CostFor(decimal orderTotal) => orderTotal >= FreeFrom ? 0m : StandardCost;
}
