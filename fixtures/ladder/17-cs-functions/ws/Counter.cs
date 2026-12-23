public delegate int Step(int n);

public class Counter
{
    private readonly Step once = n => n;

    public event Step Stepped = delegate { return 0; };

    public Step Twice() { return (n) => { return 2; }; }

    public int Count(int start)
    {
        static int Add(int a, int b) => a;
        Step add = n => { int Inner() { return n; } return n; };
        Stepped += m => m;
        return start;
    }
}
