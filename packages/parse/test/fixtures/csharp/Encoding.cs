// A BOM, CRLF line endings and non-ASCII text: Visual Studio's defaults for a new file.
using System;

namespace Encodings;

public static class Grüße
{
    public const string Café = "naïve résumé — 日本語 ✓";
    public static string Ünïcode(string name) => $"Hallo, {name}! Größe: {name.Length} 🙂";
    /// <summary>Returns the café's π, “quoted”.</summary>
    public static double π() => Math.PI;
    public static char Ω = 'Ω';
}
