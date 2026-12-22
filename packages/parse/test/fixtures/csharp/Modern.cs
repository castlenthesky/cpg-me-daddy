// C# 11 to 14: file-local types, generic math, required members, list patterns, ref structs,
// extension blocks, the field keyword, null-conditional assignment, utf8 literals.
using System.Numerics;

namespace Modern;

file static class Helpers
{
    public static T Sum<T>(ReadOnlySpan<T> values) where T : INumber<T>
    {
        T total = T.Zero;
        foreach (var v in values) total += v;
        return total;
    }
}

public ref struct Cursor(ReadOnlySpan<byte> data)
{
    private ReadOnlySpan<byte> _data = data;
    public readonly int Length => _data.Length;
    public scoped ref readonly byte Peek() => ref _data[0];
}

public class Settings
{
    public string Path { get => field; set => field = value?.Trim() ?? ""; }
    public required int Retries { get; init; }
}

public static class Extensions
{
    extension(string s)
    {
        public bool IsBlank => string.IsNullOrWhiteSpace(s);
        public string Shout() => s.ToUpperInvariant() + "!";
    }
}

public static class Patterns
{
    public static string Shape(int[] xs) => xs switch
    {
        [] => "empty",
        [var only] => $"one {only}",
        [var first, .., var last] => $"{first}..{last}",
    };

    public static void Touch(Settings? s)
    {
        s?.Path = "x";
        ReadOnlySpan<byte> magic = "CPG"u8;
        (int a, string b) = (1, "b");
        var tuple = (Count: a, Label: b);
        Span<int> stack = stackalloc int[4];
        _ = tuple.Count + stack.Length + magic.Length;
    }
}
