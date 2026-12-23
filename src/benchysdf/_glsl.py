"""The part of GLSL that the app accepts for a shape of your own, run on NumPy arrays.

A program is `#define`s, `const` globals and functions, one of them `float map(vec3 p)`. Statements are
declarations, assignments, `if`, `for`, `return`, `break` and `continue`; types are float, int, bool, vec2 to vec4,
mat2 and mat3, and arrays of them with a fixed length. The checks match `web/src/lib/ops/glsl.ts`, which turns the
same text into the app's shader:

- a function can only call the built-in ones and those above it, so nothing recurses;
- a `for` loop's start, test and step may only use its own counter, numbers and `const` globals, and its body may
  not change the counter, so every point runs the same steps;
- every evaluation runs at most LIMIT loop steps in all; the app's shader stops at the same count.

Every point of the array runs the program at once. Where an `if` depends on the point, both sides run, each on
the points it holds for, and assignments, `return`, `break` and `continue` only touch the points that are there.
"""

from __future__ import annotations

import re
import warnings
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

import numpy as np

if TYPE_CHECKING:
    from collections.abc import Callable
    from typing import TypeAlias

    Mask: TypeAlias = bool | np.ndarray

LIMIT = 4096
ALL: Mask = True  # every point
SHAPES = {"float": (), "int": (), "bool": (), "vec2": (2,), "vec3": (3,), "vec4": (4,), "mat2": (2, 2), "mat3": (3, 3)}
KINDS = {"int": np.int64, "bool": np.bool_}
SWIZZLE = ("xyzw", "rgba", "stpq")
KEYWORDS = {"const", "if", "else", "for", "return", "break", "continue", "in", "true", "false", "void", *SHAPES}
UNSUPPORTED = {"while", "do", "switch", "out", "inout", "uniform", "struct", "discard", "precision", "highp"}
# Words GLSL keeps for itself, which the GPU refuses as names.
RESERVED = {
    "attribute",
    "varying",
    "coherent",
    "volatile",
    "restrict",
    "readonly",
    "writeonly",
    "resource",
    "atomic_uint",
    "noperspective",
    "patch",
    "sample",
    "subroutine",
    "common",
    "partition",
    "active",
    "asm",
    "class",
    "union",
    "enum",
    "typedef",
    "template",
    "this",
    "goto",
    "inline",
    "noinline",
    "public",
    "static",
    "extern",
    "external",
    "interface",
    "long",
    "short",
    "double",
    "half",
    "fixed",
    "unsigned",
    "superp",
    "input",
    "output",
    "hvec2",
    "hvec3",
    "hvec4",
    "dvec2",
    "dvec3",
    "dvec4",
    "fvec2",
    "fvec3",
    "fvec4",
    "sizeof",
    "cast",
    "namespace",
    "using",
    "lowp",
    "mediump",
    "invariant",
    "smooth",
    "flat",
    "centroid",
    "layout",
    "uint",
    "uvec2",
    "uvec3",
    "uvec4",
    "ivec2",
    "ivec3",
    "ivec4",
    "bvec2",
    "bvec3",
    "bvec4",
    "mat4",
    "mat2x2",
    "mat2x3",
    "mat2x4",
    "mat3x2",
    "mat3x3",
    "mat3x4",
    "mat4x2",
    "mat4x3",
    "mat4x4",
    "sampler2D",
    "sampler3D",
    "samplerCube",
    "sampler2DShadow",
    "default",
    "case",
    "filter",
    "texture",
}

TOKEN = re.compile(
    r"(?P<num>(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fF]?)|(?P<name>[A-Za-z_]\w*)"
    r"|(?P<op>\+\+|--|[-+*/%]=|==|!=|<=|>=|&&|\|\||\^\^|[-+*/%<>=!?:;,.(){}\[\]])|(?P<space>\s+)"
)


class GLSLError(ValueError):
    """Code outside the subset, or that fails while running."""

    def __init__(self, message: str, line: int = 0) -> None:
        """`line` counts from 1, or 0 when it is not known."""
        super().__init__(f"line {line}: {message}" if line else message)


@dataclass
class Token:
    kind: str  # num, name, op or end
    text: str
    line: int


def tokens(code: str) -> list[Token]:
    """The tokens of `code`, with comments dropped and `#define NAME value` replaced everywhere after it."""
    code = re.sub(r"/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group()), code, flags=re.DOTALL)
    code = re.sub(r"//[^\n]*", "", code)
    out: list[Token] = []
    macros: dict[str, list[Token]] = {}
    for n, line in enumerate(code.split("\n"), 1):
        if line.strip().startswith("#"):
            m = re.fullmatch(r"\s*#\s*define\s+([A-Za-z_]\w*)(\(?)(.*)", line)
            if not m:
                raise GLSLError("only #define NAME value is supported", n)
            if m.group(2):
                raise GLSLError("#define with arguments is not supported; write a function", n)
            macros[m.group(1)] = _expand(_split(m.group(3), n), macros)
            continue
        out += _expand(_split(line, n), macros)
    return [*out, Token("end", "", len(code.split("\n")))]


def _split(text: str, line: int) -> list[Token]:
    out, at = [], 0
    while at < len(text):
        m = TOKEN.match(text, at)
        if not m:
            raise GLSLError(f"unexpected {text[at]!r}", line)
        if m.lastgroup != "space":
            out.append(Token(m.lastgroup or "", m.group(), line))
        at = m.end()
    return out


def _expand(found: list[Token], macros: dict[str, list[Token]]) -> list[Token]:
    out: list[Token] = []
    for t in found:
        out += [Token(r.kind, r.text, t.line) for r in macros[t.text]] if t.kind == "name" and t.text in macros else [t]
    return out


# The program is nested tuples whose first item names the kind. Expressions are num, name, call, array (an
# array built from its items), member (a swizzle), index, unary, binary and pick (the ?: operator); statements are
# block, declare, if, for, return, break, continue, assign and expr. Those that can fail while running end with
# their line.
Node: TypeAlias = tuple[Any, ...]


@dataclass
class Function:
    returns: str
    params: list[tuple[str, str]]
    body: Node


@dataclass
class Parser:
    """Recursive descent over the tokens, with the checks listed at the top of this file."""

    t: list[Token]
    at: int = 0
    consts: dict[str, Node] = field(default_factory=dict)
    functions: dict[str, Function] = field(default_factory=dict)
    counters: list[str] = field(default_factory=list)

    def peek(self, ahead: int = 0) -> Token:
        return self.t[min(self.at + ahead, len(self.t) - 1)]

    def next(self) -> Token:
        t = self.peek()
        self.at += 1
        return t

    def take(self, text: str) -> bool:
        if self.peek().text == text and self.peek().kind != "end":
            self.at += 1
            return True
        return False

    def expect(self, text: str) -> Token:
        if not self.take(text):
            raise GLSLError(f"expected {text!r}, found {self.peek().text or 'the end'!r}", self.peek().line)
        return self.t[self.at - 1]

    def name(self) -> str:
        t = self.next()
        if t.kind != "name" or t.text in KEYWORDS:
            raise GLSLError(f"expected a name, found {t.text or 'the end'!r}", t.line)
        if t.text in UNSUPPORTED:
            raise GLSLError(f"{t.text} is not supported", t.line)
        if t.text in RESERVED or t.text.startswith("gl_") or "__" in t.text:
            raise GLSLError(f"{t.text} is a word GLSL keeps for itself; choose another name", t.line)
        return t.text

    def type(self, *, void: bool = False) -> str:
        t = self.next()
        if t.text in SHAPES or (void and t.text == "void"):
            return t.text
        raise GLSLError(f"{t.text!r} is not a supported type" if t.kind == "name" else "expected a type", t.line)

    def length(self) -> int:
        n = self.peek()
        e = self.expr()
        value = Run(self.consts, {}, 1).value(e)
        if not isinstance(value, Val) or value.data.dtype != np.int64 or value.shape or int(value.data) < 1:
            raise GLSLError("an array length must be a positive int constant", n.line)
        self.expect("]")
        return int(value.data)

    def program(self) -> tuple[dict[str, Node], dict[str, Function]]:
        while self.peek().kind != "end":
            line = self.peek().line
            if self.peek().text in UNSUPPORTED:
                raise GLSLError(f"{self.peek().text} is not supported", line)
            const = self.take("const")
            kind = self.type(void=not const)
            if not const and self.peek(1).text == "(":
                self.function(kind)
                continue
            if not const:
                raise GLSLError("a global must be const", line)
            for name, n, e in self.declarators():
                if e is None:
                    raise GLSLError(f"const {name} needs a value", line)
                self.consts[name] = ("declare", kind, [(name, n, e)])
            self.expect(";")
        main = self.functions.get("map")
        if main is None or main.returns != "float" or [k for k, _ in main.params] != ["vec3"]:
            raise GLSLError("the code needs a function float map(vec3 p)")
        return self.consts, self.functions

    def function(self, returns: str) -> None:
        line = self.peek().line
        name = self.name()
        if name in self.functions or name in self.consts:
            raise GLSLError(f"{name} is defined twice", line)
        self.expect("(")
        params: list[tuple[str, str]] = []
        if not self.take(")"):
            if self.peek().text == "void" and self.peek(1).text == ")":
                self.at += 2
            else:
                while True:
                    self.take("const")
                    self.take("in")
                    kind = self.type()
                    params.append((kind, self.name()))
                    if self.peek().text == "[":
                        raise GLSLError("arrays cannot be passed to a function", self.peek().line)
                    if self.take(")"):
                        break
                    self.expect(",")
        if self.peek().text != "{":
            raise GLSLError(f"{name} needs a body", line)
        self.functions[name] = Function(returns, params, self.block())

    def declarators(self) -> list[tuple[str, int, Node | None]]:
        out: list[tuple[str, int, Node | None]] = []
        while True:
            name = self.name()
            n = self.length() if self.take("[") else 0
            out.append((name, n, self.expr() if self.take("=") else None))
            if not self.take(","):
                return out

    def block(self) -> Node:
        self.expect("{")
        body = []
        while not self.take("}"):
            if self.peek().kind == "end":
                raise GLSLError("a { is never closed", self.peek().line)
            body.append(self.statement())
        return ("block", body)

    def statement(self) -> Node:  # noqa: PLR0911 -- one return per kind of statement
        t = self.peek()
        if t.text in UNSUPPORTED:
            raise GLSLError(f"{t.text} is not supported", t.line)
        if t.text == "{":
            return self.block()
        if self.take(";"):
            return ("block", [])
        if self.take("if"):
            self.expect("(")
            test = self.expr()
            self.expect(")")
            then = self.statement()
            return ("if", test, then, self.statement() if self.take("else") else None)
        if self.take("for"):
            return self.loop(t.line)
        if self.take("return"):
            e = None if self.peek().text == ";" else self.expr()
            self.expect(";")
            return ("return", e)
        if t.text in {"break", "continue"}:
            self.at += 1
            self.expect(";")
            return (t.text,)
        if self.declares():
            s = self.declaration()
            self.expect(";")
            return s
        s = self.simple()
        self.expect(";")
        return s

    def declares(self) -> bool:
        t = self.peek()
        return t.text == "const" or (t.text in SHAPES and self.peek(1).kind == "name")

    def declaration(self) -> Node:
        self.take("const")
        kind = self.type()
        return ("declare", kind, self.declarators())

    def simple(self) -> Node:
        """An assignment, ++ or --, or an expression such as a call."""
        line = self.peek().line
        if self.peek().text in {"++", "--"}:
            op = self.next().text
            target = self.unary()
            return self.assigned(target, op[0] + "=", ("num", np.int64(1)), line)
        e = self.expr()
        if self.peek().text in {"=", "+=", "-=", "*=", "/=", "%="}:
            return self.assigned(e, self.next().text, self.expr(), line)
        if self.peek().text in {"++", "--"}:
            return self.assigned(e, self.next().text[0] + "=", ("num", np.int64(1)), line)
        return ("expr", e)

    def assigned(self, target: Node, op: str, e: Node, line: int) -> Node:
        root = target
        while root[0] in {"member", "index"}:
            root = root[1]
        if root[0] != "name":
            raise GLSLError("only a variable, or a part of one, can be assigned", line)
        if root[1] in self.counters:
            raise GLSLError(f"the loop counter {root[1]} can only change in the loop's own step", line)
        if root[1] in self.consts:
            raise GLSLError(f"{root[1]} is const", line)
        return ("assign", target, op, e, line)

    def loop(self, line: int) -> Node:
        self.expect("(")
        if self.peek().text not in {"int", "float"}:
            raise GLSLError("a for loop starts by declaring its counter, as in for (int i = 0; ...)", line)
        start = self.declaration()
        if len(start[2]) != 1 or start[2][0][2] is None or start[2][0][1]:
            raise GLSLError("a for loop declares one counter with a value", line)
        counter = start[2][0][0]
        self.expect(";")
        test = self.expr()
        self.expect(";")
        step = self.simple()
        for part in (start[2][0][2], test, step):
            for used in _names(part):
                if used != counter and used not in self.consts:
                    raise GLSLError(
                        f"a loop's start, test and step can only use its counter and consts, not {used}", line
                    )
        self.expect(")")
        self.counters.append(counter)
        body = self.statement()
        self.counters.pop()
        return ("for", start, test, step, body)

    def expr(self) -> Node:
        test = self.binary(0)
        if self.take("?"):
            a = self.expr()
            self.expect(":")
            return ("pick", test, a, self.expr())
        return test

    LEVELS = (("||",), ("^^",), ("&&",), ("==", "!="), ("<", ">", "<=", ">="), ("+", "-"), ("*", "/", "%"))

    def binary(self, level: int) -> Node:
        if level == len(self.LEVELS):
            return self.unary()
        e = self.binary(level + 1)
        while self.peek().text in self.LEVELS[level] and self.peek().kind == "op":
            e = ("binary", self.next().text, e, self.binary(level + 1))
        return e

    def unary(self) -> Node:
        if self.peek().text in {"-", "+", "!"}:
            return ("unary", self.next().text, self.unary())
        e = self.primary()
        while True:
            if self.take("."):
                e = ("member", e, self.name(), self.t[self.at - 1].line)
            elif self.take("["):
                e = ("index", e, self.expr(), self.t[self.at - 1].line)
                self.expect("]")
            else:
                return e

    def primary(self) -> Node:  # noqa: PLR0911 -- one return per kind of term
        t = self.next()
        if t.kind == "num":
            text = t.text.rstrip("fF")
            if re.fullmatch(r"\d+", text) and not t.text.endswith(("f", "F")):
                return ("num", np.int64(text))
            return ("num", np.float64(text))
        if t.text in {"true", "false"}:
            return ("num", np.bool_(t.text == "true"))
        if t.text == "(":
            e = self.expr()
            self.expect(")")
            return e
        if t.text in SHAPES:
            if self.take("["):
                n = self.length()
                return ("array", t.text, n, self.args())
            return ("call", t.text, self.args(), t.line)
        if t.kind == "name" and t.text not in KEYWORDS and t.text not in UNSUPPORTED:
            if self.peek().text == "(":
                if t.text not in self.functions and t.text not in BUILTINS:
                    raise GLSLError(f"{t.text} is not a function defined above this one", t.line)
                return ("call", t.text, self.args(), t.line)
            return ("name", t.text, t.line)
        raise GLSLError(f"unexpected {t.text or 'end'!r}", t.line)

    def args(self) -> list[Node]:
        self.expect("(")
        if self.take(")"):
            return []
        out = [self.expr()]
        while self.take(","):
            out.append(self.expr())
        self.expect(")")
        return out


def _names(e: Node) -> list[str]:
    """Every variable an expression reads."""
    if not isinstance(e, tuple):
        return []
    if e[0] == "name":
        return [e[1]]
    return [n for part in e[1:] for item in (part if isinstance(part, list) else [part]) for n in _names(item)]


@dataclass
class Val:
    """Values for every point (a leading axis of the points' number) or one for all, of a GLSL shape."""

    data: np.ndarray
    shape: tuple[int, ...]

    @property
    def varies(self) -> bool:
        return self.data.ndim > len(self.shape)


def _cast(v: Val, kind: str) -> Val:
    want = SHAPES[kind]
    if v.shape != want:
        raise GLSLError(f"a {kind} cannot hold a value of shape {v.shape or 'scalar'}")
    return Val(v.data.astype(KINDS.get(kind, np.float64)), want)


def _zero(kind: str) -> Val:
    return Val(np.zeros(SHAPES[kind], KINDS.get(kind, np.float64)), SHAPES[kind])


def _pair(a: Val, b: Val) -> tuple[np.ndarray, np.ndarray, tuple[int, ...]]:
    """Both values with a scalar widened to the other's shape."""
    if a.shape == b.shape:
        return a.data, b.data, a.shape
    if not a.shape:
        return a.data[(..., *[None] * len(b.shape))], b.data, b.shape
    if not b.shape:
        return a.data, b.data[(..., *[None] * len(a.shape))], a.shape
    raise GLSLError(f"shapes {a.shape} and {b.shape} do not go together")


def _each(*vs: Val) -> tuple[list[np.ndarray], tuple[int, ...]]:
    """Values of the same shape, or scalars widened to it."""
    shape = max((v.shape for v in vs), key=len)
    out = []
    for v in vs:
        if v.shape not in {shape, ()}:
            raise GLSLError(f"shapes {v.shape} and {shape} do not go together")
        out.append(v.data[(..., *[None] * len(shape))] if shape and not v.shape else v.data)
    return out, shape


def _components(vs: list[Val]) -> list[np.ndarray]:
    out = []
    for v in vs:
        if len(v.shape) > 1:
            raise GLSLError("a matrix cannot be taken apart here")
        out += [v.data] if not v.shape else [v.data[..., i] for i in range(v.shape[0])]
    return out


def _build(kind: str, args: list[Val]) -> Val:
    shape = SHAPES[kind]
    if not shape:
        if len(args) != 1:
            raise GLSLError(f"{kind}() takes one value")
        first = args[0].data if not args[0].shape else args[0].data[(..., *[0] * len(args[0].shape))]
        return Val(np.trunc(first).astype(np.int64) if kind == "int" else first.astype(KINDS.get(kind, np.float64)), ())
    if len(args) == 1 and not args[0].shape:
        x = args[0].data.astype(np.float64)
        if len(shape) == 2:
            return Val(x[..., None, None] * np.eye(shape[0]), shape)
        return Val(np.broadcast_to(x[..., None], (*x.shape, shape[0])).copy(), shape)
    if len(args) == 1 and len(args[0].shape) == 2 and len(shape) == 2:
        m, n = args[0].data, shape[0]
        out = np.broadcast_to(np.eye(n), (*m.shape[:-2], n, n)).copy()
        k = min(n, args[0].shape[0])
        out[..., :k, :k] = m[..., :k, :k]
        return Val(out, shape)
    parts = _components(args)
    size = int(np.prod(shape))
    if len(parts) < size or (len(parts) > size and len(args) > 1 and len(_components(args[:-1])) >= size):
        raise GLSLError(f"{kind}() needs {size} numbers, got {len(parts)}")
    data = np.stack(np.broadcast_arrays(*[p.astype(np.float64) for p in parts[:size]]), -1)
    return Val(data.reshape(*data.shape[:-1], *shape) if len(shape) == 2 else data, shape)


def _fn(f: Callable[..., np.ndarray]) -> Callable[..., Val]:
    """A built-in that works on every component alike."""

    def call(*args: Val) -> Val:
        data, shape = _each(*args)
        with np.errstate(all="ignore"):
            return Val(np.asarray(f(*[d.astype(np.float64) for d in data])), shape)

    return call


def _keep(f: Callable[..., np.ndarray]) -> Callable[..., Val]:
    """Like _fn, but ints stay ints."""

    def call(*args: Val) -> Val:
        data, shape = _each(*args)
        return Val(np.asarray(f(*data)), shape)

    return call


def _length(a: np.ndarray, shape: tuple[int, ...]) -> Val:
    return Val(np.linalg.norm(a, axis=-1) if shape else np.abs(a.astype(np.float64)), ())


def _cross(a: Val, b: Val) -> Val:
    return Val(np.cross(a.data, b.data), (3,))


def _normalize(a: Val) -> Val:
    with np.errstate(all="ignore"):
        return Val(a.data / np.linalg.norm(a.data, axis=-1, keepdims=True), a.shape)


def _reflect(i: Val, n: Val) -> Val:
    d = (i.data * n.data).sum(-1, keepdims=True)
    return Val(i.data - 2 * d * n.data, i.shape)


def _transpose(m: Val) -> Val:
    return Val(np.swapaxes(m.data, -1, -2), m.shape)


def _atan(y: Val, x: Val | None = None) -> Val:
    return _fn(np.arctan)(y) if x is None else _fn(np.arctan2)(y, x)


def _smoothstep(a: np.ndarray, b: np.ndarray, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


BUILTINS: dict[str, Callable[..., Val]] = {
    **{n: _fn(getattr(np, n)) for n in ("sin", "cos", "tan", "sinh", "cosh", "tanh", "exp", "log", "sqrt", "floor")},
    **{n: _fn(f) for n, f in {"asin": np.arcsin, "acos": np.arccos, "asinh": np.arcsinh, "acosh": np.arccosh}.items()},
    "atanh": _fn(np.arctanh),
    "atan": _atan,
    "pow": _fn(np.power),
    "exp2": _fn(np.exp2),
    "log2": _fn(np.log2),
    "inversesqrt": _fn(lambda x: 1 / np.sqrt(x)),
    "ceil": _fn(np.ceil),
    "trunc": _fn(np.trunc),
    "round": _fn(np.round),
    "roundEven": _fn(np.round),
    "fract": _fn(lambda x: x - np.floor(x)),
    "mod": _fn(lambda x, y: x - y * np.floor(x / y)),
    "radians": _fn(np.radians),
    "degrees": _fn(np.degrees),
    "abs": _keep(np.abs),
    "sign": _keep(np.sign),
    "min": _keep(np.minimum),
    "max": _keep(np.maximum),
    "clamp": _keep(lambda x, a, b: np.minimum(np.maximum(x, a), b)),
    "mix": _fn(lambda a, b, t: a + (b - a) * t),
    "step": _fn(lambda e, x: (x >= e).astype(np.float64)),
    "smoothstep": _fn(_smoothstep),
    "length": lambda a: _length(a.data, a.shape),
    "distance": lambda a, b: _length(a.data - b.data, a.shape),
    "dot": lambda a, b: Val((a.data * b.data).sum(-1) if a.shape else a.data * b.data, ()),
    "cross": _cross,
    "normalize": _normalize,
    "reflect": _reflect,
    "transpose": _transpose,
}


@dataclass
class State:
    """Which points a statement acts on: those of the enclosing branches, less those that left."""

    mask: Mask = True
    done: Mask = False  # returned from the function
    stop: Mask = False  # left the loop with break
    skip: Mask = False  # left this round of the loop with continue
    result: Val | None = None

    def active(self) -> Mask:
        m = _and(self.mask, _not(_or(self.done, _or(self.stop, self.skip))))
        if isinstance(m, np.ndarray) and m.all():
            return True
        return m


def _and(a: Mask, b: Mask) -> Mask:
    if a is True or b is False:
        return b
    if b is True or a is False:
        return a
    return np.logical_and(a, b)


def _or(a: Mask, b: Mask) -> Mask:
    if a is False or b is True:
        return b
    if b is False or a is True:
        return a
    return np.logical_or(a, b)


def _not(a: Mask) -> Mask:
    return (not a) if isinstance(a, bool) else np.logical_not(a)


def _none(a: Mask) -> bool:
    return a is False or (isinstance(a, np.ndarray) and not a.any())


def _where(m: Mask, new: Val, old: Val) -> Val:
    if m is True:
        return new
    mask = np.asarray(m)[(..., *[None] * len(new.shape))]
    return Val(np.where(mask, new.data, old.data), new.shape)


class Run:
    """Runs a parsed program on a number of points at once."""

    def __init__(self, consts: dict[str, Node], functions: dict[str, Function], n: int) -> None:
        """Constants are worked out once, in order."""
        self.functions, self.n, self.steps = {}, n, 0  # a constant cannot call a function of the code
        self.scopes: list[dict[str, list[Any]]] = [{}]
        for node in consts.values():
            self.declare(node, State())
        self.scopes.append({})
        self.functions = functions

    def call(self, name: str, args: list[Val], mask: Mask) -> Val:
        f = self.functions[name]
        if len(args) != len(f.params):
            raise GLSLError(f"{name} takes {len(f.params)} values, got {len(args)}")
        saved = self.scopes
        self.scopes = [saved[0], {n: [k, _cast(a, k)] for (k, n), a in zip(f.params, args, strict=True)}]
        st = State(mask=mask, result=None if f.returns == "void" else _zero(f.returns))
        try:
            self.run(f.body, st)
        finally:
            self.scopes = saved
        return st.result if st.result is not None else Val(np.zeros(()), ())

    def find(self, name: str, line: int = 0) -> list[Any]:
        for scope in reversed(self.scopes):
            if name in scope:
                return scope[name]
        raise GLSLError(f"{name} is not defined", line)

    def declare(self, node: Node, st: State) -> None:
        _, kind, items = node
        for name, n, e in items:
            if n:
                value = self.value(e, st) if e is not None else [_zero(kind)] * n
                if not isinstance(value, list) or len(value) != n:
                    raise GLSLError(f"{name} needs {n} values")
                self.scopes[-1][name] = [kind, [_cast(v, kind) for v in value], n]
            else:
                v = self.one(e, st) if e is not None else _zero(kind)
                if isinstance(v, list):
                    raise GLSLError(f"{name} is not an array")
                self.scopes[-1][name] = [kind, _cast(v, kind)]

    def run(self, s: Node, st: State) -> None:  # noqa: C901, PLR0912 -- one branch per kind of statement
        if _none(st.active()):
            return
        kind = s[0]
        if kind == "block":
            self.scopes.append({})
            try:
                for item in s[1]:
                    self.run(item, st)
            finally:
                self.scopes.pop()
        elif kind == "declare":
            self.declare(s, st)
        elif kind == "assign":
            self.assign(s, st)
        elif kind == "expr":
            self.value(s[1], st)
        elif kind == "if":
            test = self.scalar(s[1], st)
            if not test.varies:
                branch = s[2] if bool(test.data) else s[3]
                if branch is not None:
                    self.run(branch, st)
                return
            outer = st.mask
            st.mask = _and(outer, test.data)
            self.run(s[2], st)
            if s[3] is not None:
                st.mask = _and(outer, np.logical_not(test.data))
                self.run(s[3], st)
            st.mask = outer
        elif kind == "for":
            self.loop(s, st)
        elif kind == "return":
            active = st.active()
            if s[1] is not None and st.result is not None:
                v = self.one(s[1], st)
                st.result = _where(active, _cast(v, _kind(st.result)), st.result)
            st.done = _or(st.done, active)
        elif kind == "break":
            st.stop = _or(st.stop, st.active())
        elif kind == "continue":
            st.skip = _or(st.skip, st.active())

    def loop(self, s: Node, st: State) -> None:
        _, start, test, step, body = s
        self.scopes.append({})
        stop, skip = st.stop, st.skip
        st.stop = False
        try:
            self.declare(start, st)
            while True:
                t = self.scalar(test, st)
                if t.varies:
                    raise GLSLError("a loop's test must be the same for every point")
                if not bool(t.data) or _none(st.active()):
                    break
                self.steps += 1
                if self.steps > LIMIT:
                    warnings.warn(f"the code ran more than {LIMIT} loop steps; the rest were skipped", stacklevel=6)
                    break
                st.skip = False
                self.run(body, st)
                st.skip = False
                self.run(step, State())
        finally:
            st.stop, st.skip = stop, skip
            self.scopes.pop()

    def assign(self, s: Node, st: State) -> None:
        _, target, op, e, line = s
        active = st.active()
        new = self.one(e, st)
        if isinstance(new, list):
            raise GLSLError("arrays cannot be assigned whole", line)
        if op != "=":
            old = self.one(target, st)
            if isinstance(old, list):
                raise GLSLError("arrays cannot be assigned whole", line)
            new = self.binary(op[0], old, new)
        self.store(target, new, active, st, line)

    def store(self, target: Node, new: Val, active: Mask, st: State, line: int) -> None:
        """Writes into a variable, a part of a vector, a column of a matrix or an item of an array."""
        if target[0] == "name":
            slot = self.find(target[1], line)
            if len(slot) == 3:
                raise GLSLError("arrays cannot be assigned whole", line)
            slot[1] = _where(active, _cast(new, slot[0]), slot[1])
            return
        whole = self.value(target[1], st)
        if target[0] == "member":
            if isinstance(whole, list):
                raise GLSLError("an array has no parts by name", line)
            idx = _swizzle(target[2], whole, line)
            if len(set(idx)) != len(idx):
                raise GLSLError("a part is named twice", line)
            part = Val(np.asarray(new.data, np.float64), new.shape)
            if (len(idx),) != (part.shape or (1,)) and part.shape:
                raise GLSLError(f"{target[2]} needs {len(idx)} numbers", line)
            data = np.array(np.broadcast_to(whole.data, np.broadcast_shapes(whole.data.shape, _lanes(part, whole))))
            data[..., idx] = part.data if part.shape else part.data[..., None]
            self.store(target[1], _where(active, Val(data, whole.shape), whole), ALL, st, line)
            return
        i = self.index(target[2], st, line)
        if isinstance(whole, list):
            slot = self.find(_root(target), line)
            if target[1][0] != "name" or len(slot) != 3:
                raise GLSLError("only an array variable can be indexed here", line)
            _range(i, len(slot[1]), line)
            slot[1][i] = _where(active, _cast(new, slot[0]), slot[1][i])
            return
        _range(i, whole.shape[0] if whole.shape else 0, line)
        data = np.array(np.broadcast_to(whole.data, np.broadcast_shapes(whole.data.shape, _lanes(new, whole))))
        data[(..., i, *[slice(None)] * (len(whole.shape) - 1))] = new.data.astype(data.dtype)
        self.store(target[1], _where(active, Val(data, whole.shape), whole), ALL, st, line)

    def index(self, e: Node, st: State, line: int) -> int:
        i = self.scalar(e, st)
        if i.varies or i.data.dtype != np.int64:
            raise GLSLError("an index must be an int that is the same for every point", line)
        return int(i.data)

    def one(self, e: Node, st: State) -> Val:
        """The value of an expression that cannot be an array."""
        v = self.value(e, st)
        if isinstance(v, list):
            raise GLSLError("an array cannot be used as one value")
        return v

    def scalar(self, e: Node, st: State) -> Val:
        v = self.one(e, st)
        if v.shape:
            raise GLSLError("expected a single value")
        return v

    def value(self, e: Node, st: State | None = None) -> Val | list[Val]:  # noqa: C901, PLR0911, PLR0912 -- one branch per kind of expression
        st = st or State()
        kind = e[0]
        if kind == "num":
            return Val(np.asarray(e[1]), ())
        if kind == "name":
            slot = self.find(e[1], e[2])
            return list(slot[1]) if len(slot) == 3 else slot[1]
        if kind == "call":
            name, args = e[1], [self.one(a, st) for a in e[2]]
            if name in SHAPES:
                return _build(name, args)
            if name in self.functions:
                return self.call(name, args, st.active())
            if name not in BUILTINS:
                raise GLSLError(f"{name} cannot be called here", e[3])
            try:
                return BUILTINS[name](*args)
            except TypeError:
                raise GLSLError(f"{name} does not take {len(args)} values", e[3]) from None
        if kind == "array":
            _, k, n, args = e
            values = [_cast(self.one(a, st), k) for a in args]
            if len(values) != n:
                raise GLSLError(f"{k}[{n}] needs {n} values")
            return values
        if kind == "member":
            v = self.value(e[1], st)
            if isinstance(v, list):
                if e[2] == "length":
                    raise GLSLError("use the array's length as a number", e[3])
                raise GLSLError("an array has no parts by name", e[3])
            idx = _swizzle(e[2], v, e[3])
            return Val(v.data[..., idx[0]], ()) if len(idx) == 1 else Val(v.data[..., idx], (len(idx),))
        if kind == "index":
            v = self.value(e[1], st)
            i = self.index(e[2], st, e[3])
            if isinstance(v, list):
                _range(i, len(v), e[3])
                return v[i]
            _range(i, v.shape[0] if v.shape else 0, e[3])
            return Val(v.data[(..., i, *[slice(None)] * (len(v.shape) - 1))], v.shape[1:])
        if kind == "unary":
            v = self.one(e[2], st)
            if e[1] == "!":
                return Val(np.logical_not(v.data), v.shape)
            return Val(-v.data, v.shape) if e[1] == "-" else v
        if kind == "binary":
            op = e[1]
            if op in {"&&", "||"}:
                a = self.scalar(e[2], st)
                if not a.varies and bool(a.data) == (op == "||"):
                    return a  # the right side is not evaluated, as in GLSL
                b = self.scalar(e[3], st)
                return Val(np.logical_and(a.data, b.data) if op == "&&" else np.logical_or(a.data, b.data), ())
            return self.binary(op, self.one(e[2], st), self.one(e[3], st))
        if kind == "pick":
            test = self.scalar(e[1], st)
            if not test.varies:
                return self.value(e[2] if bool(test.data) else e[3], st)
            a, b = self.one(e[2], st), self.one(e[3], st)
            if a.shape != b.shape:
                raise GLSLError("both sides of ?: must have the same shape")
            return _where(
                test.data, a, Val(np.broadcast_to(b.data, np.broadcast_shapes(a.data.shape, b.data.shape)), b.shape)
            )
        raise GLSLError(f"cannot evaluate {kind}")

    def binary(self, op: str, a: Val, b: Val) -> Val:  # noqa: C901, PLR0911 -- one return per kind of operator
        if op == "*" and (len(a.shape) == 2 or len(b.shape) == 2) and a.shape and b.shape:
            if len(a.shape) == 2 and len(b.shape) == 2:
                return Val(np.einsum("...kr,...ck->...cr", a.data, b.data), a.shape)
            if len(a.shape) == 2:
                return Val((a.data * b.data[..., :, None]).sum(-2), b.shape)
            return Val((b.data * a.data[..., None, :]).sum(-1), a.shape)
        if op in {"==", "!="}:
            x, y, shape = _pair(a, b)
            same = np.asarray(np.equal(x, y).all(tuple(range(-len(shape), 0))))  # all over no axes changes nothing
            return Val(same if op == "==" else np.logical_not(same), ())
        if op in {"<", ">", "<=", ">="} or op == "^^":
            if a.shape or b.shape:
                raise GLSLError(f"{op} compares single values")
            f = {"<": np.less, ">": np.greater, "<=": np.less_equal, ">=": np.greater_equal, "^^": np.not_equal}[op]
            return Val(f(a.data, b.data), ())
        x, y, shape = _pair(a, b)
        ints = x.dtype == np.int64 and y.dtype == np.int64
        with np.errstate(all="ignore"):
            if op == "+":
                return Val(x + y, shape)
            if op == "-":
                return Val(x - y, shape)
            if op == "*":
                return Val(x * y, shape)
            if op == "/":
                return Val(np.trunc(x / y).astype(np.int64) if ints else x / y, shape)
            if op == "%":
                if not ints:
                    raise GLSLError("% works on ints; use mod() for floats")
                return Val(np.fmod(x, y), shape)
        raise GLSLError(f"unknown operator {op}")


def _kind(v: Val) -> str:
    if v.data.dtype == np.int64:
        return "int"
    if v.data.dtype == np.bool_:
        return "bool"
    return {(): "float", (2,): "vec2", (3,): "vec3", (4,): "vec4", (2, 2): "mat2", (3, 3): "mat3"}[v.shape]


def _lanes(part: Val, whole: Val) -> tuple[int, ...]:
    return (*part.data.shape[: part.data.ndim - len(part.shape)], *whole.shape)


def _root(e: Node) -> str:
    while e[0] != "name":
        e = e[1]
    return e[1]


def _range(i: int, n: int, line: int) -> None:
    if not 0 <= i < n:
        raise GLSLError(f"index {i} is outside 0 to {n - 1}", line)


def _swizzle(fields: str, v: Val, line: int) -> list[int]:
    if len(v.shape) != 1:
        raise GLSLError(f".{fields} needs a vector", line)
    for names in SWIZZLE:
        if all(c in names[: v.shape[0]] for c in fields) and len(fields) <= 4:
            return [names.index(c) for c in fields]
    raise GLSLError(f"a vec{v.shape[0]} has no part .{fields}", line)


class Program:
    """A parsed program: call it with (N, 3) points to get map(p) at each, as float64."""

    def __init__(self, code: str) -> None:
        """Parses and checks `code`; raises GLSLError where it leaves the subset."""
        self.consts, self.functions = Parser(tokens(code)).program()
        Run(self.consts, self.functions, 1)  # the constants, which may fail on their own

    def __call__(self, p: np.ndarray) -> np.ndarray:
        """map(p) for every point."""
        p = np.asarray(p, np.float64)
        run = Run(self.consts, self.functions, len(p))
        out = run.call("map", [Val(p, (3,))], ALL)
        return np.broadcast_to(out.data.astype(np.float64), (len(p),)).copy()
