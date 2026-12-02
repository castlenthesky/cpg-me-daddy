from shapes import Shape, Square, make


def total(shapes: list[Shape]) -> int:
    return sum(s.area() for s in shapes)


def main():
    sq = make(2)
    sq.area()
    base = Shape()
    base.area()
    Square(3).area()
    print(total([sq, base]))
    undefined_name()
