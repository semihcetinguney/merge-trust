namespace Shop;

public class Cart
{
    private readonly List<string> _names = [];

    /// <summary>The product that was added last, for the "undo" button.</summary>
    public string? LastAdded => _names.LastOrDefault();

    public void Add(string name) => _names.Add(name);

    /// <summary>The products as text, one on each line.</summary>
    public string Receipt()
    {
        _names.Sort(StringComparer.OrdinalIgnoreCase);
        return string.Join("\n", _names);
    }
}
