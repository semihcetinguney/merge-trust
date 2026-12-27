namespace FluentValidation.Tests;

using FluentValidation.Internal;
using Xunit;

public class MergeTrustSiblingChain {
	[Fact]
	public void Property_with_a_longer_name_is_no_child() {
		var parent = new PropertyChain(new[] { "Address" });
		var sibling = new PropertyChain(new[] { "AddressLine" });

		Assert.False(sibling.IsChildChainOf(parent));
	}
}
