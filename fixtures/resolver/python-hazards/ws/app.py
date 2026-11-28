import pkg.core
from pkg import assist, Base
from pkg.core import helper as h
from pkg.shapes import *


class Child(Base):
    def go(self):
        return self.run()


def main():
    assist()
    h()
    square(3)
    pkg.core.helper()
    return Child().go()
