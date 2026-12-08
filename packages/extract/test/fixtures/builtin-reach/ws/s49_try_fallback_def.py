try:
    from numpy import sum
except ImportError:
    def sum(x):
        return x
def f(a):
    return sum(a)
