using Shop;

namespace Shop.Tests;

internal static class TestProducts
{
    public static Product Pen(decimal price = 2m) => new("Pen", price);
}
