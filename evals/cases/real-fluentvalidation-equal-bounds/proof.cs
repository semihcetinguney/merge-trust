namespace FluentValidation.Tests;

using System;
using FluentValidation.Validators;
using Xunit;

public class MergeTrustBounds {
	[Fact]
	public void Upper_bound_must_be_larger() {
		var inverted = Record.Exception(() => RangeValidatorFactory.CreateInclusiveBetween<object, char>('c', 'a'));
		var equal = Record.Exception(() => RangeValidatorFactory.CreateInclusiveBetween<object, char>('c', 'c'));

		Assert.True(inverted is ArgumentOutOfRangeException && equal is ArgumentOutOfRangeException);
	}
}
