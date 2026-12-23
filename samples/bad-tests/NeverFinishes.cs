using CartDemo;

namespace CartDemo.Tests;

// Waits forever. Use with a short time limit, such as --timeout 40.
public class MergeTrustNeverFinishes
{
    [Fact]
    public void Total_with_discount()
    {
        Thread.Sleep(Timeout.Infinite);

        Assert.Equal(0m, new Cart().Total());
    }
}
