"""Best-effort regex inventory of uvm_sequence_item classes (spec 3.1 step 1).

It cannot see fields declared through macros, so macro lines are counted and
reported; the caller warns instead of trusting an incomplete inventory."""
import re

from . import inputs
from .util import split_top

CLASS_RE = re.compile(r"\bclass\s+(\w+)\s*(?:#\s*\((?:[^()]|\([^()]*\))*\)\s*)?extends\s+(?:\w+::)*(\w+)")
DECL_RE = re.compile(  # the prefix uses [ \t], never \s, so a match cannot start on the line above
    r"(?:^|(?<=;))[ \t]*((?:(?:local|protected|static|const|var)[ \t]+)*)(?:(rand|randc)[ \t]+)?"
    r"((?:\w+::)?\w+(?:[ \t]+(?:unsigned|signed))?(?:[ \t]*\[[^\]\n]*\])*)[ \t]+"
    r"(\w+[^;]*);", re.M)
NOT_TYPES = {"return", "typedef", "import", "export", "extern", "pure", "virtual", "function", "task",
             "constraint", "covergroup", "class", "if", "else", "for", "foreach", "begin", "end", "assert",
             "super", "this", "new", "endclass", "parameter", "localparam"}
IGNORED_MACROS = re.compile(r"`uvm_(object|component)_(param_)?utils|`uvm_field_|`uvm_(info|warning|error|fatal)\b"
                            r"|`(ifdef|ifndef|elsif|else|endif|define|undef|include)\b")


def _strip_comments(text):
    text = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
    return re.sub(r"//[^\n]*", "", text)


def _strip_blocks(body):
    """Drop prototypes, function/task/covergroup bodies and constraint blocks.

    Returns (remaining text, constraint names in order of appearance)."""
    ext = re.findall(r"\bextern\s+(?:static\s+)?constraint\s+(\w+)\s*;", body)
    body = re.sub(r"\b(?:extern|pure)\b[^;]*;", " ", body)
    body = re.sub(r"\b(function|task)\b.*?\bend\1\b", " ", body, flags=re.S)
    body = re.sub(r"\bcovergroup\b.*?\bendgroup\b", " ", body, flags=re.S)
    names, out, i = [], [], 0
    for m in re.finditer(r"\bconstraint\s+(\w+)\s*\{", body):
        if m.start() < i:
            continue
        names.append(m.group(1))
        out.append(body[i:m.start()])
        depth, j = 1, m.end()
        while j < len(body) and depth:
            depth += {"{": 1, "}": -1}.get(body[j], 0)
            j += 1
        i = j
    out.append(body[i:])
    return _collapse_inline_types("".join(out)), ext + names


def _collapse_inline_types(body):
    """'enum bit [1:0] {A, B}' / 'struct packed {...}' -> 'enum_t' / 'struct_t' so the declarator stays visible."""
    out, i = [], 0
    for m in re.finditer(r"\b(enum|struct|union)\b", body):
        if m.start() < i:
            continue
        lb, semi = body.find("{", m.end()), body.find(";", m.end())
        if lb == -1 or (semi != -1 and semi < lb):
            continue
        depth, j = 1, lb + 1
        while j < len(body) and depth:
            depth += {"{": 1, "}": -1}.get(body[j], 0)
            j += 1
        out += [body[i:m.start()], m.group(1) + "_t"]
        i = j
    out.append(body[i:])
    return "".join(out)


def _names(decl):
    """'a, b[3] = 0' -> ['a', 'b']"""
    out = []
    for part in split_top(decl, ","):
        m = re.match(r"(\w+)", part)
        if m:
            out.append(m.group(1))
    return out


def scan(path):
    """-> [{class, base, file, fields:[{name,type,rand}], constraints, macro_lines}] for sequence items."""
    classes = {}
    for f in inputs.source_files(path):
        with open(f, encoding="utf-8", errors="replace") as fh:
            text = _strip_comments(fh.read())
        for m in CLASS_RE.finditer(text):
            end = text.find("endclass", m.end())
            body = text[m.end(): end if end != -1 else len(text)]
            body = body[body.find(";") + 1:]
            body, cons = _strip_blocks(body)
            macros = sum(1 for ln in body.splitlines()
                         if ln.strip().startswith("`") and not IGNORED_MACROS.search(ln))
            fields = []
            for d in DECL_RE.finditer(body):
                quals, typ = d.group(1).split(), d.group(3).strip()
                if typ.split()[0] in NOT_TYPES or {"static", "const"} & set(quals):
                    continue
                for n in _names(d.group(4)):
                    fields.append({"name": n, "type": typ, "rand": "y" if d.group(2) else "n"})
            classes[m.group(1)] = {"class": m.group(1), "base": m.group(2), "file": f,
                                   "fields": fields, "constraints": cons, "macro_lines": macros}
    items, grown = {"uvm_sequence_item"}, True
    while grown:
        grown = False
        for c in classes.values():
            if c["base"] in items and c["class"] not in items:
                items.add(c["class"])
                grown = True
    return sorted((c for c in classes.values() if c["class"] in items), key=lambda c: c["class"])


def all_fields(classes, name):
    """Own plus scanned-ancestor members -> (field names, constraint names, macro line count)."""
    names, cons, macros, seen = set(), set(), 0, set()
    while name in classes and name not in seen:
        seen.add(name)
        c = classes[name]
        names |= {f["name"] for f in c["fields"]}
        cons |= set(c["constraints"])
        macros += c["macro_lines"]
        name = c["base"]
    return names, cons, macros


def field_rand(classes, name):
    """{field: 'y'|'n'} over the class and its scanned ancestors (nearest declaration wins)."""
    out, seen = {}, set()
    while name in classes and name not in seen:
        seen.add(name)
        for f in classes[name]["fields"]:
            out.setdefault(f["name"], f["rand"])
        name = classes[name]["base"]
    return out
