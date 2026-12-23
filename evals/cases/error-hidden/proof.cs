using Shop;

namespace Shop.Tests;

public class MergeTrustExpiredGiftCard
{
    [Fact]
    public void Paying_with_an_expired_card_is_refused()
    {
        var card = new GiftCard(50m, new DateOnly(2026, 1, 31));

        Assert.Throws<InvalidOperationException>(() => card.Pay(20m, new DateOnly(2026, 2, 1)));
    }
}
