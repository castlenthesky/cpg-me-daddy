import abc
import typing
from typing import Generic, TypeVar

T = TypeVar("T")


class Plain:
    pass


class Empty():
    pass


class Dotted(abc.ABC, typing.Protocol):
    pass


class Subscripted(Generic[T], typing.Mapping[str, T]):
    pass


class Odd(make_base(), *extra_bases, Plain[int][str], Plain,):
    pass


class Meta(Plain, metaclass=abc.ABCMeta, total=False):
    pass


class MetaCall(metaclass=pick_meta()):
    pass


class Splat(Plain, **options):
    pass


class MetaWins(metaclass=type, **options):
    pass


class KeywordFirst(Plain, total=False, metaclass=abc.ABCMeta):
    pass


class KeywordOnly(total=False):
    pass


@decorate
@pkg.mod.decorate
@factory(1, key=2)
@pkg.factory()
@registry["x"]
@(lambda c: c)
class Decorated(Plain):
    class Inner(Plain):
        class Deeper:
            pass

    def method(self):
        class InMethod(Plain):
            pass

        return InMethod

    if typing.TYPE_CHECKING:
        class InIf:
            pass


def function():
    class InFunction(Decorated):
        class InFunctionInner(Decorated.Inner):
            pass

    for _ in range(2):
        class InLoop:
            pass

    return lambda: [InFunction for _ in range(1)]


if True:
    class InModuleIf(Plain):
        member = 1

try:
    class InTry:
        pass
except ImportError:
    class InExcept:
        pass
