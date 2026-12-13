from __future__ import annotations as future_alias
from base import Base as Renamed, Other, Same as Same
from . import Sibling as Alias
from .pkg import (Thing as OtherThing)
import pkg.mod as module_alias


def function():
    from base import Base as LocalRenamed

    class Local(LocalRenamed):
        from base import Inner as InClass
