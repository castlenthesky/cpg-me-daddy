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
