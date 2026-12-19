class Writes:
    def __init__(self, value):
        self.first = value
        self.second: int = 2
        self.annotation_only: int
        self.third += 1
        self.fourth, (self.fifth, *self.sixth) = 1, (2, 3)
        self.seventh = self.eighth = 8
        self.nested.attr = 1
        self.items[0] = 1
        other.ninth = 9
        del self.tenth
        for self.eleventh in range(1):
            pass
        with thing() as self.twelfth:
            pass
        values = [1 for self.thirteenth in range(1)]
        setattr(self, "fourteenth", 14)
        setattr(self, 'fifteenth', 15)
        setattr(other, "not_mine", 1)
        object.__setattr__(self, "sixteenth", 16)
        self.__setattr__("seventeenth", 17)
        super().__setattr__("eighteenth", 18)
        Writes.__setattr__(self, "nineteenth", 19)
        other.__setattr__("not_mine_either", 1)
        self.first = 2

    def later(self):
        def inner():
            self.twentieth = 20

        callback = lambda: setattr(self, "twenty_first", 21)

        class Local:
            self.twenty_second = 22

        (self).twenty_third = 23
        setattr((self), ("twenty_fourth"), 24)
        self.first = 3


class Dynamic:
    def name_variable(self, name):
        setattr(self, name, 1)


class DynamicFString:
    def run(self, i):
        setattr(self, f"x{i}", 1)


class DynamicConcat:
    def run(self):
        object.__setattr__(self, "a" "b", 1)


class DynamicDict:
    def run(self, key):
        self.__dict__[key] = 1


class DynamicUpdate:
    def run(self, **kw):
        self.__dict__.update(kw)


class DynamicVars:
    def run(self, key):
        vars(self)[key] = 1


class DynamicSetitem:
    def run(self):
        self.__dict__.__setitem__("k", 1)


class DynamicParenthesized:
    def run(self, key):
        (self.__dict__)[key] = 1


class DynamicVarsSetdefault:
    def run(self):
        vars(self).setdefault("x", 1)


class DynamicSuper:
    def __setattr__(self, name, value):
        super().__setattr__(name, value)


class NotDynamic:
    def run(self, other):
        other.__dict__.update({})
        setattr(other, name, 1)
        vars(other)["x"] = 1
        print(self.__dict__["x"])
        self.__dict__.get("x")


class NoParam:
    def run():
        x.y = 1

    @staticmethod
    def static(target):
        target.made = 1


class ClassWriter:
    @classmethod
    def setup(cls):
        cls.registry = {}
        setattr(cls, "handler", None)

    def __init_subclass__(cls, **kw):
        cls.hook = 1


class BodyExec:
    exec("x = 1")


class BodyEval:
    value = eval("1")


class BodyLocals:
    locals()["x"] = 1


class BodyVars:
    vars().update(x=1)


class BodyVarsArgument:
    vars(object)


class BodyNestedOnly:
    def run(self):
        exec("x = 1")

    lam = lambda: eval("1")

    class Inner:
        exec("y = 1")


class BodyDecorator:
    @register(eval("key"))
    def run(self):
        pass


# A statement's own block in the class body (for, while, try, with) is the class scope: only a def's,
# class's or lambda's body and a def's or class's type parameters are their own scopes.
class BodyFor:
    for _ in range(1):
        exec("x = 1")


class BodyWhile:
    while False:
        value = eval("1")


class BodyTry:
    try:
        exec("x = 1")
    except Exception:
        pass


# Decision 447: a nested header runs in the class scope (dynamicBody), except a type parameter's bound
# (PEP 695: its own lazily evaluated annotation scope) and every body.
class HeaderDefault:
    def run(self, key=eval("k")):
        pass


class HeaderAnnotation:
    def run(self, key: eval("T")):
        pass


class HeaderReturn:
    def run(self) -> eval("T"):
        pass


class HeaderKeywordDefault:
    def run(self, *, key=locals()):
        pass


class HeaderStarAnnotation:
    def run(self, *args: vars()):
        pass


class HeaderNestedBase:
    class Inner(make(vars())):
        pass


class HeaderNestedKeyword:
    class Inner(metaclass=pick(exec("x = 1"))):
        pass


class HeaderLambdaDefault:
    f = lambda key=eval("1"): key


class HeaderTypedDefault:
    def run(self, key: int = eval("k")):
        pass


class HeaderTypedDefaultAnnotation:
    def run(self, key: eval("T") = 1):
        pass


class HeaderTypeParamOnly:
    def run[T: eval("T")](self):
        pass


class HeaderNestedTypeParamOnly:
    class Inner[T: eval("T")]:
        pass


class Outer:
    class Inner:
        def __init__(self):
            self.inner_only = 1


class WriteOrder:
    def run(self, opener):
        with opener(setattr(self, "opened", 1)) as self.handle:
            pass


# BMO-256 (controller decision 482): a write through the instance's __dict__ with a literal key names the
# attribute; any other key, and every update(...), stays dynamic.
class DictLiteral:
    def run(self):
        self.__dict__["one"] = 1
        self.__dict__['two'] += 1
        vars(self)["three"] = 3
        (self.__dict__)[("four")] = 4
        del self.__dict__["five"]
        self.__dict__["six"], other = 1, 2
        for self.__dict__["seven"] in items:
            pass
        self.__dict__["eight"]["deep"] = 1


class DictCalls:
    def run(self):
        self.__dict__.setdefault("one", 1)
        vars(self).setdefault('two', 2)
        self.__dict__.__setitem__("three", 3)
        vars(self).setdefault("four")


class DictKeyTuple:
    def run(self):
        self.__dict__["a", "b"] = 1


class DictKeySlice:
    def run(self):
        self.__dict__["a":"b"] = 1


class DictKeyFString:
    def run(self, i):
        self.__dict__[f"x{i}"] = 1


class DictKeyNotAName:
    def run(self):
        self.__dict__["not a name"] = 1


class DictKeyConcat:
    def run(self):
        vars(self)["a" "b"] = 1


class DictSetdefaultVariable:
    def run(self, key):
        self.__dict__.setdefault(key, 1)


class DictSetitemVariable:
    def run(self, key):
        self.__dict__.__setitem__(key, 1)


class DictSetdefaultSplat:
    def run(self, args):
        self.__dict__.setdefault(*args)


class DictUpdateLiteral:
    def run(self):
        self.__dict__.update(one=1)


class DictUpdateMapping:
    def run(self):
        vars(self).update({"one": 1})


class DictMixed:
    def run(self, key):
        self.__dict__["named"] = 1
        self.__dict__[key] = 2


class DictOther:
    def run(self, other):
        other.__dict__["one"] = 1
        vars(other).setdefault("two", 2)
        self.child.__dict__["three"] = 3


class DictKeyComment:
    def run(self):
        self.__dict__[  # a comment is no key
            "commented"
        ] = 1
