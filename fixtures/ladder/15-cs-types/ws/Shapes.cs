namespace Acme.Shapes;

public struct Point { }

internal interface IShape
{
    double Area();
}

public class Box<T>
{
    private enum Side { Left, Right }
}

public record Size(int Width, int Height);

public delegate void Resized(Size size);
