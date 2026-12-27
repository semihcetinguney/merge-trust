namespace FluentValidation.Tests;

using System;
using FluentValidation.Results;
using FluentValidation.TestHelper;
using Xunit;

public class MergeTrustFailureWithoutName {
	[Fact]
	public void Other_failure_may_have_no_name() {
		var validator = new InlineValidator<Person>();
		validator.RuleFor(x => x).Custom((_, context) => context.AddFailure(new ValidationFailure(null, "Not allowed")));
		validator.RuleFor(x => x.Surname).NotEmpty();
		var result = validator.TestValidate(new Person());

		var error = Record.Exception(() => { result.ShouldHaveValidationErrorFor(x => x.Surname); });

		Assert.Null(error);
	}
}
