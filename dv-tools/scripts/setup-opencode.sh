#!/usr/bin/env bash
set -euo pipefail
pkg=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)
server=$pkg/mcp/dv-tools-mcp

if [ ! -x "$server" ]; then
	if chmod +x "$server"; then
		echo "opencode: made ${server#"$pkg"/} executable"
	else
		echo "warning: could not make $server executable: its MCP server will not start" >&2
	fi
fi

py=${DV_TOOLS_PYTHON:-python3}
command -v "$py" >/dev/null 2>&1 || { echo "error: $py not found (needed to update the opencode config)" >&2; exit 1; }

"$py" - "$server" <<'PY'
import json
import os
import sys
import tempfile


class ParseError(Exception):
    pass


def skip(text, i):
    n = len(text)
    while i < n:
        c = text[i]
        if c in " \t\r\n\ufeff":
            i += 1
        elif text.startswith("//", i):
            j = text.find("\n", i + 2)
            i = n if j < 0 else j + 1
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            if j < 0:
                raise ParseError("unterminated comment at offset %d" % i)
            i = j + 2
        else:
            break
    return i


class Node:
    def __init__(self, kind, start, end, value=None, members=None):
        self.kind = kind
        self.start = start
        self.end = end
        self.value = value
        self.members = members if members is not None else []


class Member:
    def __init__(self, key, key_start, value):
        self.key = key
        self.key_start = key_start
        self.value = value


class Parser:
    def __init__(self, text):
        self.s = text
        self.n = len(text)

    def string(self, i):
        j = i + 1
        while j < self.n:
            c = self.s[j]
            if c == "\\":
                j += 2
            elif c == '"':
                j += 1
                try:
                    v = json.loads(self.s[i:j])
                except ValueError:
                    raise ParseError("invalid string at offset %d" % i)
                return v, j
            elif c == "\n":
                raise ParseError("newline in string at offset %d" % i)
            else:
                j += 1
        raise ParseError("unterminated string at offset %d" % i)

    def value(self, i):
        i = skip(self.s, i)
        if i >= self.n:
            raise ParseError("unexpected end of file")
        c = self.s[i]
        if c == "{":
            return self.object(i)
        if c == "[":
            return self.array(i)
        if c == '"':
            v, j = self.string(i)
            return Node("string", i, j, value=v)
        j = i
        while j < self.n and self.s[j] not in " \t\r\n,}]/":
            j += 1
        if j == i:
            raise ParseError("unexpected character %r at offset %d" % (c, i))
        tok = self.s[i:j]
        try:
            v = json.loads(tok)
        except ValueError:
            raise ParseError("invalid value %r at offset %d" % (tok, i))
        return Node("scalar", i, j, value=v)

    def object(self, i):
        start = i
        i = skip(self.s, i + 1)
        members = []
        while True:
            if i >= self.n:
                raise ParseError("unterminated object at offset %d" % start)
            if self.s[i] == "}":
                return Node("object", start, i + 1, members=members)
            if self.s[i] != '"':
                raise ParseError("expected key at offset %d" % i)
            key, j = self.string(i)
            key_start = i
            i = skip(self.s, j)
            if i >= self.n or self.s[i] != ":":
                raise ParseError("expected ':' at offset %d" % i)
            val = self.value(i + 1)
            members.append(Member(key, key_start, val))
            i = skip(self.s, val.end)
            if i < self.n and self.s[i] == ",":
                i = skip(self.s, i + 1)
                continue
            if i < self.n and self.s[i] == "}":
                return Node("object", start, i + 1, members=members)
            raise ParseError("expected ',' or '}' at offset %d" % i)

    def array(self, i):
        start = i
        i = skip(self.s, i + 1)
        items = []
        while True:
            if i >= self.n:
                raise ParseError("unterminated array at offset %d" % start)
            if self.s[i] == "]":
                return Node("array", start, i + 1, members=items)
            val = self.value(i)
            items.append(val)
            i = skip(self.s, val.end)
            if i < self.n and self.s[i] == ",":
                i = skip(self.s, i + 1)
                continue
            if i < self.n and self.s[i] == "]":
                return Node("array", start, i + 1, members=items)
            raise ParseError("expected ',' or ']' at offset %d" % i)


def parse(text):
    p = Parser(text)
    i = skip(text, 0)
    node = p.value(i)
    j = skip(text, node.end)
    if j != len(text):
        raise ParseError("unexpected content at offset %d" % j)
    return node


def to_py(node):
    if node.kind == "object":
        d = {}
        for m in node.members:
            d[m.key] = to_py(m.value)
        return d
    if node.kind == "array":
        return [to_py(x) for x in node.members]
    return node.value


def member(node, key):
    found = None
    for m in node.members:
        if m.key == key:
            found = m
    return found


def line_start(text, pos):
    return text.rfind("\n", 0, pos) + 1


def line_indent(text, pos):
    prefix = text[line_start(text, pos):pos]
    k = 0
    while k < len(prefix) and prefix[k] in " \t":
        k += 1
    return prefix[:k]


def dump(value, indent):
    raw = json.dumps(value, indent=2, ensure_ascii=False)
    lines = raw.split("\n")
    if len(lines) == 1:
        return raw
    return lines[0] + "\n" + "\n".join(indent + line for line in lines[1:])


def replace_value(text, node, value):
    indent = line_indent(text, node.start)
    return text[:node.start] + dump(value, indent) + text[node.end:]


def insert_member(text, obj, key, value):
    close = obj.end - 1
    had_members = bool(obj.members)
    if had_members:
        last = obj.members[-1]
        j = skip(text, last.value.end)
        if not (j < close and text[j] == ","):
            text = text[:last.value.end] + "," + text[last.value.end:]
            close += 1
    ls = line_start(text, close)
    own_line = text[ls:close].strip() == ""
    key_json = json.dumps(key, ensure_ascii=False)
    if had_members:
        mind = line_indent(text, obj.members[0].key_start)
    elif own_line:
        mind = text[ls:close] + "  "
    if own_line:
        prop = mind + key_json + ": " + dump(value, mind)
        return text[:ls] + prop + "\n" + text[ls:]
    inline = key_json + ": " + json.dumps(value, ensure_ascii=False)
    if had_members:
        return text[:close] + " " + inline + text[close:]
    return text[:close] + " " + inline + " " + text[close:]


def write_file(path, text):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    mode = None
    if os.path.exists(path):
        mode = os.stat(path).st_mode
    fd, tmp = tempfile.mkstemp(prefix=".opencode-", dir=directory)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        if mode is not None:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def describe(old):
    if isinstance(old, dict):
        command = old.get("command")
        if isinstance(command, list):
            return " ".join(str(x) for x in command)
        if old.get("type") == "remote":
            return "remote " + str(old.get("url"))
    return json.dumps(old, ensure_ascii=False)


def main():
    server = sys.argv[1]
    desired = {"type": "local", "command": [server]}
    home = os.path.expanduser("~")
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
    config_dir = os.path.join(base, "opencode")

    path = None
    for name in ("opencode.jsonc", "opencode.json", "config.json"):
        candidate = os.path.join(config_dir, name)
        if os.path.isfile(candidate):
            path = candidate
            break
    text = None
    root = None
    if path is not None:
        with open(path, encoding="utf-8") as fh:
            text = fh.read()
        if text.strip():
            try:
                root = parse(text)
            except ParseError as err:
                print("opencode: cannot parse %s: %s" % (path, err), file=sys.stderr)
                return 1
            if root.kind != "object":
                print("opencode: cannot update %s: top level is not an object" % path, file=sys.stderr)
                return 1
        else:
            root = None
    if path is None:
        path = os.path.join(config_dir, "opencode.json")

    if root is None:
        config = {"$schema": "https://opencode.ai/config.json", "mcp": {"servers": {"dv-tools": desired}}}
        write_file(path, json.dumps(config, indent=2, ensure_ascii=False) + "\n")
        print("opencode: registered MCP server dv-tools -> %s (in %s)" % (server, path))
        return 0

    mcp_member = member(root, "mcp")
    if mcp_member is not None and mcp_member.value.kind != "object":
        print("opencode: cannot update %s: mcp is not an object" % path, file=sys.stderr)
        return 1
    mcp_node = mcp_member.value if mcp_member is not None else None

    servers_node = None
    entry = None
    if mcp_node is not None:
        servers_member = member(mcp_node, "servers")
        if servers_member is not None:
            if servers_member.value.kind != "object":
                print("opencode: cannot update %s: mcp.servers is not an object" % path, file=sys.stderr)
                return 1
            servers_node = servers_member.value
            entry = member(servers_node, "dv-tools")
        if entry is None:
            entry = member(mcp_node, "dv-tools")

    if entry is not None:
        old = to_py(entry.value)
        if isinstance(old, dict) and old.get("type") == "local" and old.get("command") == [server]:
            print("opencode: MCP server dv-tools already registered (see: opencode mcp list)")
            return 0
        new_text = replace_value(text, entry.value, desired)
        write_file(path, new_text)
        print("opencode: re-registered MCP server dv-tools -> %s (was: %s)" % (server, describe(old)))
        return 0

    if servers_node is not None:
        new_text = insert_member(text, servers_node, "dv-tools", desired)
    elif mcp_node is not None:
        legacy = any(m.key not in ("timeout", "servers") for m in mcp_node.members)
        if legacy:
            new_text = insert_member(text, mcp_node, "dv-tools", desired)
        else:
            new_text = insert_member(text, mcp_node, "servers", {"dv-tools": desired})
    else:
        new_text = insert_member(text, root, "mcp", {"servers": {"dv-tools": desired}})
    write_file(path, new_text)
    print("opencode: registered MCP server dv-tools -> %s (in %s)" % (server, path))
    return 0


sys.exit(main())
PY

links=${DV_TOOLS_BIN_LINKS:-$HOME/.local/bin}
mkdir -p "$links"
for f in "$pkg"/bin/*; do
	l=$links/$(basename "$f")
	if [ -L "$l" ] && [ "$(readlink -f "$l")" = "$(readlink -f "$f")" ]; then
		echo "link ok: $l"
	elif [ -L "$l" ] && { [ ! -e "$l" ] || case "$(readlink "$l")" in */dv-tools/bin/*) true ;; *) false ;; esac; }; then
		ln -sfn "$f" "$l"
		echo "relinked: $l -> $f"
	elif [ -e "$l" ] || [ -L "$l" ]; then
		echo "left alone: $l exists and is not a link to $f" >&2
	else
		ln -s "$f" "$l"
		echo "linked: $l -> $f"
	fi
done
case ":$PATH:" in
*":$links:"*) ;;
*) echo "note: $links is not on PATH; add it so the commands are found" >&2 ;;
esac
