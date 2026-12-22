// Top-level statements, a .NET 10 file-based app directive, global usings and an attribute target.
#:package Humanizer@2.14.1
global using System.Text;
using Humanizer;

[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("Shop.Tests")]

var builder = new StringBuilder();
foreach (var (index, word) in args.Index())
{
    builder.AppendLine($"{index}: {word.Humanize()}");
}

if (args is { Length: > 0 } && int.TryParse(args[0], out var count))
{
    Console.WriteLine(new string('*', count));
}

Console.WriteLine(builder.ToString());
return builder.Length > 0 ? 0 : 1;

static string Greet(string? name = null) => name switch { null => "hi", _ => $"hi {name}" };
