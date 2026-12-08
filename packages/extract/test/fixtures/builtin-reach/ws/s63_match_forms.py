class K:
    __match_args__ = ('x',)
    x = 0


v = 0
match v:
    case [_, max]:
        pass
    case {'k': min}:
        pass
    case K(x=len):
        pass
    case 1 as abs:
        pass
    case sum:
        pass


def f(a):
    return sum(a), max(a), min(a), len(a), abs(a)
