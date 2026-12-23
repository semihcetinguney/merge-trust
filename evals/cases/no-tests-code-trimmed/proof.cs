using Shop;

namespace Shop.Tests;

public class MergeTrustCodeSpaces
{
    [Fact]
    public void Spaces_around_the_code_are_ignored()
    {
        Assert.Equal("GIFT5", CodeParser.Parse("  gift5"));
        Assert.Equal("GIFT5", CodeParser.Parse("gift5  "));
    }
}
