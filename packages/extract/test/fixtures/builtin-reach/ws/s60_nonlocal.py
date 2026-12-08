def outer():
    sum = len

    def inner(a):
        nonlocal sum
        return sum(a)

    return inner
