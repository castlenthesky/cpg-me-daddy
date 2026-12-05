def h1(a):
    try:
        x = g(a)
        if x:
            return x
    except (KeyError, ValueError) as e:
        log(e)
        raise
    except:
        pass
    else:
        y = 2
    finally:
        close()
    return 0


def h2(items):
    total = 0
    for item in items:
        if item is None:
            continue
        while item > 0:
            item -= 1
            if item == 3:
                break
        else:
            total += item
        if total > 10:
            break
    else:
        total = -1
    return total


def h3(cmd):
    try:
        match cmd.split():
            case ["go", direction] if direction in DIRS:
                move(direction)
            case ["quit" | "exit"]:
                return None
            case [*rest]:
                pass
            case other:
                log(other)
    except ValueError:
        return 1
