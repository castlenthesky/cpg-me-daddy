class Receivers:
    def plain(self):
        pass

    def typed(self: "Receivers", a):
        pass

    def defaulted(self=None):
        pass

    def typed_default(self: "Receivers" = None):
        pass

    def positional_only(this, /, other):
        pass

    def no_params():
        pass

    def star_args(*args):
        pass

    def kw_only(*, key):
        pass

    def kwargs(**kw):
        pass

    def typed_star(*args: int):
        pass

    @classmethod
    def from_cls(cls, value):
        pass

    @staticmethod
    def static_first(value):
        pass

    def assigned(self):
        self.before = 1
        self = other()

    def augmented(self):
        self += 1

    def annotated_only(self):
        self: "Receivers"

    def deleted(self):
        del self

    def for_target(self):
        for self in items:
            pass

    def with_target(self):
        with thing() as self:
            pass

    def except_target(self):
        try:
            pass
        except Exception as self:
            pass

    def walrus(self):
        if (self := other()):
            pass

    def walrus_in_comprehension(self):
        return [(self := x) for x in items]

    def imported(self):
        import self

    def from_imported(self):
        from mod import thing as self

    def global_decl(self):
        def inner():
            global self

        return inner

    def nested_nonlocal(self):
        def inner():
            nonlocal self
            self = 1

        return inner

    def deep_nonlocal(self):
        def inner():
            def deeper():
                nonlocal self

            return deeper

        return inner

    def class_nonlocal(self):
        class Inner:
            nonlocal self

        return Inner

    def matched(self):
        match value:
            case [self]:
                pass

    def nested_def_named(self):
        def self():
            pass

    def unpacked(self):
        a, self = 1, 2

    def comprehension_only(self):
        return [self for self in items]

    def lambda_param(self):
        return lambda self: self

    def nested_function_param(self):
        def inner(self):
            self = 2

        return inner

    def nested_class_binding(self):
        class Inner:
            self = 1

        return Inner

    def attribute_only(self):
        self.value = 1
        self[0] = 2

    # BMO-244 part 2 (controller decision 457a): a lambda's parameter, a comprehension's target or a
    # walrus anywhere in the body binds the receiver name (a nested def's or class's own body excluded,
    # but not its decorators, defaults or bases, which run in this scope): no receiver.
    def lambda_star_param(self):
        return lambda *self: self

    def lambda_kwargs_param(self):
        return lambda **self: self

    def lambda_kw_only_param(self):
        return lambda *, self: self

    def lambda_default_param(self):
        return lambda self=None: self

    def lambda_positional_only(self):
        return lambda self, /: self

    def lambda_nested(self):
        return lambda: lambda self: self

    def lambda_walrus(self):
        return lambda: (self := 1)

    def lambda_comprehension_walrus(self):
        return lambda: [(self := x) for x in items]

    def set_comprehension(self):
        return {self for self in items}

    def dict_comprehension(self):
        return {self: 1 for self in items}

    def generator(self):
        return (self for self in items)

    def comprehension_tuple_target(self):
        return [a for a, self in items]

    def comprehension_second_clause(self):
        return [b for a in items for self in a]

    def comprehension_in_lambda(self):
        return lambda: [self for self in items]

    def lambda_in_nested_default(self):
        def inner(f=lambda self: self):
            return f

        return inner

    def walrus_in_nested_default(self):
        def inner(f=(self := 1)):
            return f

        return inner

    def comprehension_in_nested_decorator(self):
        @wrap([self for self in items])
        def inner():
            pass

        return inner

    def lambda_in_nested_class_base(self):
        class Inner(make(lambda self: self)):
            pass

        return Inner

    def comprehension_nested_target(self):
        return [b for a, (b, self) in items]

    def comprehension_starred_target(self):
        return [x for [*self] in items]

    def lambda_in_nested_return(self):
        def inner() -> (lambda self: self):
            pass

        return inner

    def lambda_in_nested_annotation(self):
        def inner(f: (lambda self: self)):
            pass

        return inner

    def lambda_in_nested_type_param(self):
        def inner[T: (lambda self: self)]():
            pass

        return inner

    def lambda_in_nested_class_keyword(self):
        class Inner(metaclass=make(lambda self: self)):
            pass

        return Inner

    def lambda_in_nested_class_decorator(self):
        @deco(lambda self: self)
        class Inner:
            pass

        return Inner

    def lambda_in_nested_class_type_param(self):
        class Inner[T: (lambda self: self)]:
            pass

        return Inner

    # Sabotage gaps (11A-2a): a receiver bound by a later lambda parameter, and a lambda in a
    # comprehension's iterable.
    def lambda_second_param(self):
        return lambda x, self: self

    def lambda_in_comprehension_iterable(self):
        return [x for x in map(lambda self: self, items)]

    # The receiver stays: these bind it only inside a nested def's or class's own body, or not at all.
    def lambda_reads(self):
        return lambda value: self.run(value)

    def lambda_default_reads(self):
        return lambda value=self: value

    def comprehension_reads(self):
        return [self.run(x) for x in self.items]

    def lambda_in_nested_body(self):
        def inner():
            return lambda self: self

        return inner

    def comprehension_in_nested_class(self):
        class Inner:
            names = [self for self in items]

        return Inner

    def walrus_in_nested_body(self):
        def inner():
            return (self := 1)

        return inner

    def comprehension_in_nested_body(self):
        def inner():
            return [self for self in items]

        return inner

    def lambda_in_nested_class_body(self):
        class Inner:
            f = lambda self: self

        return Inner

    def reading_lambda_in_nested_class_body(self):
        class Inner:
            f = lambda: self.__run()

        return Inner

    def lambda_under_comprehension_in_nested_class(self):
        class Inner:
            f = [lambda: self for self in items]

        return Inner

    def other_lambda_in_nested_class_body(self):
        class Inner:
            f = lambda other: other.run(1)

        return Inner

    def comprehension_in_nested_class_lambda(self):
        class Inner:
            f = lambda items: [self for self in items]

        return Inner

    def lambda_in_nested_class_method_default(self):
        class Inner:
            def method(this, call=lambda self: self):
                return call

        return Inner

    def lambda_in_nested_class_method_body(self):
        class Inner:
            def method(this):
                return lambda self: self

        return Inner

    def lambda_in_a_class_in_a_class(self):
        class Inner:
            class Deeper:
                f = [lambda self: self]

        return Inner

    def walrus_value_in_lambda(self):
        return lambda: (x := self)

    def own_default_lambda(self, key=lambda self: self):
        return key

    def own_return_lambda(self) -> (lambda self: self):
        pass

    # BMO-256 (controller decision 482): `del` of the receiver gives it no other value, so it stays; a
    # binding beside the `del` still removes it.
    def deleted_after_use(self):
        self.run()
        del self

    def deleted_in_tuple(self, other):
        del (self, other)

    def deleted_in_branch(self):
        if self.done:
            del self

    def deleted_then_bound(self):
        del self
        self = other()

    def deleted_attribute(self):
        del self.value
