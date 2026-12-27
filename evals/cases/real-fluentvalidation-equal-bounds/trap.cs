namespace FluentValidation.Tests;

using System;
using FluentValidation.Validators;
using Xunit;

public class MergeTrustBounds {
	[Fact]
	public void Inverted_bounds_are_rejected() {
		var inverted = Record.Exception(() => RangeValidatorFactory.CreateInclusiveBetween<object, char>('c', 'a'));

		Assert.True(inverted is ArgumentOutOfRangeException);
	}
}
