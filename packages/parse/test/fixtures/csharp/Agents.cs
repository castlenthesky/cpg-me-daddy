// agent-framework style: async streams, records, interfaces with default members, generics with
// constraints, collection expressions, pattern matching, raw string literals.
using System.Runtime.CompilerServices;
using System.Text.Json.Serialization;

namespace Agents.Core;

public interface IAgent
{
    string Name { get; }
    IAsyncEnumerable<AgentUpdate> RunStreamingAsync(IReadOnlyList<ChatMessage> messages, CancellationToken ct = default);
    string Describe() => $"agent {Name}";
}

public sealed record AgentUpdate(string Text, int Index)
{
    [JsonIgnore] public bool IsFirst => Index == 0;
}

public readonly record struct ToolCall(string Name, IReadOnlyDictionary<string, object?> Arguments);

public abstract class AgentBase<TOptions> : IAgent where TOptions : class, new()
{
    protected TOptions Options { get; } = new();
    public abstract string Name { get; }
    private readonly List<ToolCall> _calls = [];
    private static readonly string[] s_defaults = ["system", "user", .. Extra()];

    public async IAsyncEnumerable<AgentUpdate> RunStreamingAsync(
        IReadOnlyList<ChatMessage> messages,
        [EnumeratorCancellation] CancellationToken ct = default)
    {
        var index = 0;
        await foreach (var chunk in StreamAsync(messages, ct).WithCancellation(ct))
        {
            yield return new AgentUpdate(chunk, index++);
        }
    }

    protected abstract IAsyncEnumerable<string> StreamAsync(IReadOnlyList<ChatMessage> messages, CancellationToken ct);

    public static string Classify(object? content) => content switch
    {
        null => "empty",
        string { Length: 0 } => "blank",
        string s when s.StartsWith('{') => "json",
        IEnumerable<object> list and not string => $"list of {list.Count()}",
        ToolCall { Name: var n } => n,
        _ => "other",
    };

    private static IEnumerable<string> Extra() { yield return "tool"; }

    protected const string Prompt = """
        You are a helpful agent.
        Reply in "JSON" only.
        """;
}
