import functools
import os.path as osp


class Members:
    import json
    from os import path as p, sep
    plain = 1
    annotated: int = 2
    only_annotated: int
    a, (b, *c) = 1, (2, 3)
    d = e = 4
    f += 1
    g[0] = 1
    h.attr = 2
    type Alias = int
    walrus = (w := 3)
    del g[(gone := 5)]

    def method(self):
        inner = 1

    async def coroutine(self):
        pass

    @staticmethod
    def static(x):
        pass

    @classmethod
    def klass(cls):
        pass

    @property
    def prop(self):
        return 1

    @prop.setter
    def prop(self, value):
        pass

    @functools.lru_cache(maxsize=8)
    def cached(self):
        pass

    @functools.cached_property
    def cached_prop(self):
        pass

    @abc_mod.abstractmethod
    @other["x"]
    def stacked(self):
        pass

    class Nested:
        nested_name = 1

    lam = lambda self, q=(k := 5): self

    comp = [x for x in range(3)]

    del plain

    for loop_var in range(2):
        in_for = 1
    else:
        in_for_else = 2

    while False:
        in_while = 1

    if os_flag:
        def conditional(self):
            pass
    elif other_flag:
        conditional = None
    else:
        from os import conditional

    try:
        from json import loads
    except ImportError as error:
        def loads(text):
            pass
    finally:
        in_finally = 1

    with open_thing() as (handle, other_handle):
        in_with = 1

    match command:
        case [first, *rest]:
            in_case = 1
        case {"key": value, **others}:
            pass
        case Point(x=px) | Point(y=px):
            pass
        case str() as captured:
            pass

    global made_global
    made_global = 1
    made_global_def = 2

    def method(self):
        pass


class Globals:
    nonlocal_free = 1
    global g1, g2

    def g1(self):
        self.dropped = 1

    g2 = 2
    kept = 3
