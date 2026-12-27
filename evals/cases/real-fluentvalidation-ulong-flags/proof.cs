namespace FluentValidation.Tests;

using System;
using Xunit;

public class MergeTrustUlongFlags {
	[Flags]
	private enum Rights : ulong {
		Read = 1,
		Owner = 0x8000000000000000
	}

	[Fact]
	public void Highest_bit_is_valid() {
		var validator = new InlineValidator<Tuple<Rights>>();
		validator.RuleFor(x => x.Item1).IsInEnum();
		bool? valid = null;

		Record.Exception(() => valid = validator.Validate(Tuple.Create(Rights.Read | Rights.Owner)).IsValid);

		Assert.True(valid == true);
	}
}
