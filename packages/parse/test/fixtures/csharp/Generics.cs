// Delegates, events, nested generics, covariance, local functions, lambdas with attributes,
// checked arithmetic, using declarations, lock, and top-level type forwarding.
using System;
using System.Collections.Concurrent;
using IntMap = System.Collections.Generic.Dictionary<int, string>;
using static System.Math;

namespace Pipeline
{
    public delegate TOut Step<in TIn, out TOut>(TIn input);

    public interface IHandler<in TRequest, TResponse> where TRequest : IRequest<TResponse>
    {
        Task<TResponse> Handle(TRequest request, CancellationToken cancellationToken);
    }

    public class Mediator
    {
        private readonly ConcurrentDictionary<Type, Func<object, Task<object?>>> _handlers = new();
        private readonly object _gate = new();
        public event EventHandler<string>? Published;

        public async Task<TResponse> Send<TResponse>(IRequest<TResponse> request)
        {
            ArgumentNullException.ThrowIfNull(request);
            var handler = _handlers.GetOrAdd(request.GetType(), static t => Build(t));
            var result = await handler(request);
            lock (_gate) { Published?.Invoke(this, request.GetType().Name); }
            return (TResponse)result!;

            static Func<object, Task<object?>> Build(Type t) => [Obsolete] async (object r) => await Task.FromResult<object?>(r);
        }

        public int Scale(int x)
        {
            using var scope = new Scope();
            int Local(int y) => checked(y * 2);
            return Max(Local(x), unchecked((int)uint.MaxValue));
        }

        public IntMap Names() => new() { [1] = "one", [2] = "two" };
    }

    internal sealed class Scope : IDisposable { public void Dispose() { } }
}
