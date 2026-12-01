"""The vPlan column schema, read from vplan_schema.tsv.

vplan_schema.tsv is shared byte-for-byte with the bash/qsv implementation. The
column set, the CLI flag for each column, stage ownership and the legal enum
values are declared there exactly once; nothing in this package hardcodes a
column name, a flag spelling or an enum member.

Adding a column is one line in that file. If it ever stops being one line,
something here has grown a second copy of the truth.
"""

import os

# Feature_ID and Link_to_Coverage are checked against literal regexes rather
# than an enum. Both are printed verbatim by `columns` and quoted verbatim in
# lint messages, so the POSIX spelling used by the awk implementation is kept
# for display while matching uses the Python equivalent. They describe the same
# language; [[:alnum:]_] is [0-9A-Za-z_] under the C locale.
FID_RE = r"^[A-Z0-9]+([.][A-Z0-9_]+){1,3}$"
FID_RE_DISPLAY = FID_RE
COV_RE = r"^[0-9A-Za-z_]+[.][0-9A-Za-z_]+_cg[.][0-9A-Za-z_]+$"
COV_RE_DISPLAY = r"^[[:alnum:]_]+[.][[:alnum:]_]+_cg[.][[:alnum:]_]+$"


class SchemaError(Exception):
    """The schema file is missing, unreadable, or parsed into nothing usable."""


class Column:
    __slots__ = ("name", "flag", "aliases", "stage", "case", "values")

    def __init__(self, name, flag, aliases, stage, case, values):
        self.name = name
        self.flag = flag
        self.aliases = aliases
        self.stage = stage
        self.case = case
        self.values = values

    @property
    def is_enum(self):
        return self.case in ("ci", "cs")

    @property
    def case_insensitive(self):
        return self.case == "ci"


class Schema:
    def __init__(self, path):
        if not os.path.isfile(path):
            raise SchemaError("missing schema: %s" % path)
        self.path = path
        self.columns = []
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                line = line.rstrip("\n")
                if line.startswith("#") or not line.strip():
                    continue
                parts = line.split("\t")
                if len(parts) < 6:
                    continue
                name, flag, aliases, stage, case, values = parts[:6]
                self.columns.append(
                    Column(
                        name=name,
                        flag=flag,
                        aliases=() if aliases == "-" else tuple(aliases.split(",")),
                        stage=stage,
                        case=case,
                        values=() if values == "*" else tuple(values.split("|")),
                    )
                )

        if not self.columns:
            raise SchemaError("no columns found in %s" % path)
        # A schema that parsed into zero enum rules would wave every value
        # through, which reads exactly like "every value is legal". The awk
        # implementation guards the same way, for the same reason.
        if not any(c.is_enum for c in self.columns):
            raise SchemaError("no enum columns found in %s" % path)

        self.names = [c.name for c in self.columns]
        self._by_name = {c.name: c for c in self.columns}
        self._by_flag = {}
        for c in self.columns:
            self._by_flag[c.flag] = c.name
            for a in c.aliases:
                self._by_flag[a] = c.name

    @property
    def header_line(self):
        """The one legal header row, as it is written to disk."""
        return ",".join(self.names)

    def col_for_flag(self, flag):
        """Resolve a CLI flag (canonical or alias) to a column name, or None."""
        return self._by_flag.get(flag)

    def column(self, name):
        return self._by_name.get(name)

    def check_enum(self, name, value):
        """Return None if legal, else the exact error message.

        An empty value is always legal: the lint, not the writer, decides when a
        blank becomes a defect, and it is stage-aware.
        """
        col = self._by_name.get(name)
        if col is None or not col.is_enum or value == "":
            return None
        if col.case_insensitive:
            ok = any(v.lower() == value.lower() for v in col.values)
        else:
            ok = value in col.values
        if ok:
            return None
        return "ERROR: %s=%s is not one of: %s" % (name, value, " | ".join(col.values))

    def stages(self):
        """Columns grouped by owning stage, stage order outside, file order in.

        Missing_Coverage is column 16 but belongs to stage 2, so plain schema
        order would interleave the groups.
        """
        owned = [c for c in self.columns if c.stage != "-"]
        return sorted(owned, key=lambda c: c.stage)
