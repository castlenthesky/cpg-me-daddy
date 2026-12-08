def outer():
    sum = len

    def inner(a):
        global sum
        return sum(a)

    return inner
