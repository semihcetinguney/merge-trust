namespace Shop;

internal static class CodeParser
{
    /// <summary>The code in the form that it is stored in.</summary>
    public static string Parse(string input) => input.TrimStart().ToUpperInvariant();
}
