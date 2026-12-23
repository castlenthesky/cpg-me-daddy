public interface IMoney { int Scale(); }

public class Money : IMoney
{
    private readonly int cents, scale;

    public int Cents => cents;

    public string Currency { get; private set; }

    public Money(int cents) { }

    public Money Add(Money other) { return other; }

    public Money Add(int cents) { return this; }

    public static Money operator +(Money a, Money b) => a;

    public static explicit operator int(Money money) { return money.cents; }

    int IMoney.Scale() { return scale; }

    public int this[int index] { get { return index; } }
}
