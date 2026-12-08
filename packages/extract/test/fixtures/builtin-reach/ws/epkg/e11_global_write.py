__all__ = ['a']
a = 1
def extend():
    global __all__
    __all__ = ['a', 'b']
