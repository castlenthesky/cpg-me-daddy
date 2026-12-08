import sys

__all__ = ['a']
a = 1


def max(x):
    return x


sys.modules[__name__].__all__.append('max')
