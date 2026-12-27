namespace FluentValidation.Tests;

using Xunit;

public class MergeTrustCreditCard {
	[Fact]
	public void Card_without_normal_digits_is_invalid() {
		var validator = new InlineValidator<Person>();
		validator.RuleFor(x => x.CreditCard).CreditCard();

		Assert.False(validator.Validate(new Person { CreditCard = "\u06602" }).IsValid || validator.Validate(new Person { CreditCard = "---" }).IsValid);
	}
}
