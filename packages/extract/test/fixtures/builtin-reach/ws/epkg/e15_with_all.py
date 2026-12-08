import contextlib

with contextlib.nullcontext():
    __all__ = ['a']
a = 1
