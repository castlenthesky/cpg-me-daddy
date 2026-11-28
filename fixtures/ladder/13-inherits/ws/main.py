from base import Shape


class Square(Shape):
    pass


class Tile(Square, metaclass=type):
    pass
