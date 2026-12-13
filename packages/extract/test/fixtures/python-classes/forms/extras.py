class Commented(  # header comment
    Base,  # after a base
    # a standalone comment
    metaclass=Meta,
):
    @decorate  # after a decorator
    def method(  # before the first parameter
        # a standalone comment
        self,  # after it
        other,
    ):
        setattr(self, r"raw", 1)
        setattr(self, u"uni", 2)
        setattr(self, """triple""", 3)
        setattr(self, R'raw_upper', 4)
        setattr(  # a comment before the arguments
            self, "commented", 5
        )

    async def run(self):
        async for self.async_target in source():
            pass
        async with context() as self.async_alias:
            pass


class Bytes:
    def method(self):
        setattr(self, b"x", 1)


def outer():
    shared = 1
    other = 2

    class InFunction:
        nonlocal shared
        shared = 3
        kept = 4
        other = 5

        def method(self):
            nonlocal other

    return InFunction
