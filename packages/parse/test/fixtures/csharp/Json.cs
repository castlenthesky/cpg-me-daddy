// Newtonsoft.Json style: classic C#, regions, preprocessor branches, explicit interfaces, indexers,
// operators, unsafe code and goto in a reader loop.
#define HAVE_BIG_INTEGER
using System;
using System.Globalization;
#if HAVE_BIG_INTEGER
using System.Numerics;
#endif

namespace Newtonish.Json
{
    public enum JsonToken { None = 0, StartObject, EndObject, Integer = 7, String }

    public abstract partial class JsonReader : IDisposable
    {
        #region Properties
        private int _depth;
        protected internal State CurrentState { get { return _currentState; } }
        public virtual object this[string key] { get => Lookup(key); set => Store(key, value); }
        #endregion

        protected enum State { Start, Property, Finished }
        private State _currentState;

        public abstract bool Read();

        void IDisposable.Dispose()
        {
            Dispose(true);
            GC.SuppressFinalize(this);
        }

        protected virtual void Dispose(bool disposing) { if (disposing) _depth = 0; }

        internal unsafe int Sum(int* values, int length)
        {
            int total = 0;
            for (int i = 0; i < length; i++) total += values[i];
            fixed (char* p = "abc") { total += p[0]; }
            return total;
        }

        internal bool ParseNumber(string s, out object? value)
        {
            int index = 0;
        retry:
            switch (s[index])
            {
                case '-':
                case '+':
                    index++;
                    goto retry;
                case >= '0' and <= '9':
#if HAVE_BIG_INTEGER
                    value = BigInteger.Parse(s, CultureInfo.InvariantCulture);
#else
                    value = long.Parse(s, CultureInfo.InvariantCulture);
#endif
                    return true;
                default:
                    value = null;
                    return false;
            }
        }

        public static JsonReader operator +(JsonReader a, int depth) { a._depth += depth; return a; }
        public static explicit operator int(JsonReader r) => r._depth;
        private object Lookup(string key) => throw new NotSupportedException(key);
        private void Store(string key, object value) { }
    }
}
