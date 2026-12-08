def f(a):
    sum = np.sum
    return (lambda b: sum(b))(a)
