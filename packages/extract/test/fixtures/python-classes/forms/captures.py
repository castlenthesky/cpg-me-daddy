# BMO-256 (controller decision 482): the defs nested in a method whose receiver name is the method's
# parameter (PythonClassMember.captures).
class Captures:
    def reads(self):
        def inner():
            return self.run()

        return inner

    def never_reads(self):
        def inner():
            return 1

        return inner

    def deep(self):
        def outer():
            def middle():
                def innermost():
                    return self.run()

                return innermost

            return middle

        return outer

    def several(self):
        def first():
            pass

        async def second():
            await self.run()

        @wrap
        def third(x=1, *args, key=2, **kw):
            pass

        if first:

            def fourth():
                pass

        for _ in ():
            try:
                pass
            finally:

                def fifth():
                    pass

        return first, second, third

    @classmethod
    def through_cls(cls):
        def inner():
            return cls.make()

        return inner

    def other_name(this):
        def inner(self):
            return this.run()

        return inner

    def own_parameter(self):
        def inner(self):
            def below():
                return self

            return below

        return inner

    def own_typed_parameter(self):
        def inner(self: "Captures"):
            pass

        return inner

    def own_default_parameter(self):
        def inner(a, self=None):
            pass

        return inner

    def own_keyword_parameter(self):
        def inner(*, self):
            pass

        return inner

    def own_star_parameter(self):
        def inner(*self):
            pass

        return inner

    def own_kwargs_parameter(self):
        def inner(**self):
            pass

        return inner

    def own_positional_only_parameter(self):
        def inner(self, /):
            pass

        return inner

    def default_reads(self):
        def inner(me=self):
            return me

        return inner

    def rebound(self):
        def inner():
            self = 1

            def below():
                return self

            return below

        return inner

    def rebound_by_for(self):
        def inner():
            for self in items:
                pass

        return inner

    def rebound_by_import(self):
        def inner():
            import self

        return inner

    def rebound_by_annotation(self):
        def inner():
            self: int

        return inner

    def rebound_by_del(self):
        def inner():
            del self

        return inner

    def rebound_by_walrus(self):
        def inner():
            return (self := 1)

        return inner

    def rebound_by_nested_def(self):
        def inner():
            def self():
                pass

        return inner

    def declared_global(self):
        def inner():
            global self

            def below():
                return self

            return below

        return inner

    # Decision 457a's reading of a site's scope holds in a nested def too.
    def lambda_parameter(self):
        def inner():
            return lambda self: self

        return inner

    def comprehension_target(self):
        def inner():
            return [self for self in items]

        return inner

    def lambda_below(self):
        def inner():
            def below():
                return lambda self: self

            return below

        return inner

    def sibling(self):
        def bad(self):
            pass

        def good():
            return self

        return bad, good

    # A class in the method: its methods are not listed, and a def beside it is.
    def local_class(self):
        class Local:
            def method(this):
                return self.run()

            def reader():
                def inside():
                    return self

                return inside

        def after():
            return self

        return Local, after

    # A lambda in the body of a class in the def: cpg gives its calls the def's scope.
    def class_lambda(self):
        def inner():
            class Local:
                f = lambda self: self.run()

            return Local

        def beside():
            class Local:
                f = lambda other: other.run()

            return Local

        def under_comprehension():
            class Local:
                f = [lambda: self.run() for self in items]

            return Local

        def mangled():
            class Local:
                f = lambda: self.__run()

            return Local

        return inner, beside, under_comprehension, mangled

    # A lambda in the header of a def in the def runs in the outer one's scope.
    def lambda_in_default_below(self):
        def inner():
            def below(call=lambda self: self):
                return call

            return below

        return inner

    # No receiver, so no captures.
    def no_receiver(self):
        self = other()

        def inner():
            return self

        return inner

    def lambda_only(self):
        return lambda: self.run()

    def own_lambda_parameter(self):
        call = lambda self: self

        def inner():
            return self

        return call, inner

    def deleted(self):
        def inner():
            return self

        del self
        return inner


class Outer:
    class Nested:
        def run(self):
            def inner():
                return self

            return inner


def factory():
    class Local:
        def run(self):
            def inner():
                return self

            return inner

    return Local
