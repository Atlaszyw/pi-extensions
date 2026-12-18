// fsdbobj: the SystemVerilog class objects stored in an FSDB and the value
// changes of their fields, using Synopsys FsdbReader (no license); objq's helper.
//
//   fsdbobj serve F [--sig NAME]...
//
// serve reads the tree once and then answers requests, one per stdin line,
// until stdin closes (exit 0); the requests are described at serve() below.
// Errors go to stderr: an FSDB that cannot be opened exits 1, bad usage 2.
// Build with build_fsdbobj.sh.
//
// Objects live under the $object_root scope: an OBJECT_BEGIN callback (its
// data starts with the object name) is followed by one VAR callback per field
// until OBJECT_END. Value changes of a field declared only inside Object
// blocks come back from ffrGetVC() indirectly: the returned buffer holds a
// pointer to the value. Static class members are declared once more outside
// any Object block (under $hidden_class) and read like ordinary signals.
#include "ffrAPI.h"
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <algorithm>
#include <map>
#include <set>
#include <string>
#include <vector>

namespace {

enum { SEEN_IN_OBJECT = 1, SEEN_OUTSIDE = 2 };

typedef unsigned long long Tick;  // FSDB time: (H << 32) | L

struct Field {
    std::string object, cls, name;
    fsdbVarIdcode id;
    const char *kind;
    int width;  // bit width for vec fields, 0 otherwise
};

// An RTL variable named by serve --sig.
struct Sig {
    fsdbVarIdcode id;  // -1: not in the FSDB
    const char *kind;
    int width;
    Sig() : id(-1), kind(NULL), width(0) {}
};

struct EnumVal {
    std::string bits, name;
};

struct ScopeRead {
    std::string path;
    fsdbLUOff var_off;
};

struct Tree {
    std::string path;              // the enclosing scopes, joined with '.'
    std::vector<size_t> path_len;  // path's length before each enclosing scope
    int group_depth;               // inside a struct, array or record
    bool in_object;
    std::string object, cls;
    std::vector<Field> fields;
    std::map<fsdbVarIdcode, ushort_T> var_dtid;  // idcode -> data type idcode
    std::map<ushort_T, std::vector<EnumVal> > enums;  // data type idcode -> literals
    std::vector<std::pair<Tick, Tick> > dumpoff;  // dump-off ranges [begin, end)
    std::vector<ScopeRead> scope_reads;  // scopes to read variables from
    std::vector<std::string> group_prefix;  // enclosing struct/record names
    std::vector<unsigned char> seen;  // per idcode: SEEN_* flags
    std::vector<std::string> tops;    // top-level scopes FsdbReader does not hide
    std::map<std::string, Sig> sigs;  // serve --sig names
    Tree() : group_depth(0), in_object(false) {}
};

const char OBJECT_ROOT[] = "$object_root.";

// "addr[7:0]" -> "addr"; other names are left as they are.
std::string strip_range(const char *name) {
    std::string s(name);
    size_t n = s.size();
    if (n == 0 || s[n - 1] != ']') return s;
    size_t lb = s.rfind('[');
    if (lb == std::string::npos) return s;
    std::string r = s.substr(lb + 1, n - lb - 2);
    size_t colon = r.find(':');
    if (colon == std::string::npos || colon == 0 || colon + 1 == r.size()) return s;
    if (r.find_first_not_of("-0123456789:") != std::string::npos) return s;
    return s.substr(0, lb);
}

const char *field_kind(const fsdbTreeCBDataVar *v) {
    if (v->type == FSDB_VT_STRING) return v->is_class_in_obj ? "handle" : "string";
    if (v->type == FSDB_VT_VCD_REAL &&
        (v->bytes_per_bit == FSDB_BYTES_PER_BIT_4B || v->bytes_per_bit == FSDB_BYTES_PER_BIT_8B))
        return "real";
    return "vec";
}

int var_width(const fsdbTreeCBDataVar *v, const char *kind) {
    return strcmp(kind, "vec") ? 0 : abs(v->lbitnum - v->rbitnum) + 1;
}

std::string field_name(const Tree &t, const char *raw) {
    std::string name = strip_range(raw);
    std::string prefix;
    for (size_t i = 0; i < t.group_prefix.size(); i++)
        if (!t.group_prefix[i].empty()) prefix += t.group_prefix[i] + ".";
    if (!prefix.empty() && name.compare(0, prefix.size(), prefix) != 0) name = prefix + name;
    return name;
}

void add_enum(Tree &t, ushort_T id, byte_T val_type, uint_T val_len, ushort_T count,
              char **literal_arr, byte_T **val_arr) {
    if (!literal_arr || !val_arr ||
        (val_type != FSDB_ENUM_VALUE_TYPE_LOGIC && val_type != FSDB_ENUM_VALUE_TYPE_VERILOG_LOGIC))
        return;
    std::vector<EnumVal> &out = t.enums[id];
    out.clear();
    for (ushort_T i = 0; i < count; i++) {
        if (!literal_arr[i] || !val_arr[i]) continue;
        std::string bits;
        bool ok = true;
        for (uint_T j = 0; j < val_len; j++) {
            byte_T b = val_arr[i][j];
            char c = b == FSDB_BT_VCD_0 ? '0' : b == FSDB_BT_VCD_1 ? '1'
                   : b == FSDB_BT_VCD_X ? 'x' : b == FSDB_BT_VCD_Z ? 'z' : 0;
            if (!c) { ok = false; break; }
            bits += c;
        }
        if (ok && !bits.empty()) {
            EnumVal e;
            e.bits = bits;
            e.name = literal_arr[i];
            out.push_back(e);
        }
    }
}

bool path_component(const std::string &path, const char *name) {
    size_t len = strlen(name);
    size_t pos = 0;
    while ((pos = path.find(name, pos)) != std::string::npos) {
        bool left = pos == 0 || path[pos - 1] == '.';
        bool right = pos + len == path.size() || path[pos + len] == '.';
        if (left && right) return true;
        pos += len;
    }
    return false;
}

struct ScopeFrame {
    size_t prev_len;
    bool has_child;
    bool is_obj, is_hidden, is_sig;
    fsdbLUOff var_off;
};

struct ScopeTreeState {
    Tree *tree;
    std::string path;
    std::vector<ScopeFrame> stack;
    std::set<std::string> sig_scopes;
};

void finish_scope(ScopeTreeState &s, const ScopeFrame &f, const std::string &path) {
    if (!f.is_sig && (f.has_child || !(f.is_obj || f.is_hidden))) return;
    ScopeRead r;
    r.path = path;
    r.var_off = f.var_off;
    s.tree->scope_reads.push_back(r);
}

bool_T scope_cb(fsdbTreeCBType type, void *client, void *data) {
    ScopeTreeState *s = (ScopeTreeState *)client;
    if (type == FSDB_TREE_CBT_BEGIN_TREE) {
        s->path.clear();
        if (!s->stack.empty()) {
            s->stack.clear();
        }
        return 1;
    }
    if (type == FSDB_TREE_CBT_SCOPE) {
        const fsdbTreeCBDataScope *sc = (const fsdbTreeCBDataScope *)data;
        if (s->stack.empty() && !sc->is_hidden_scope) {
            std::string name = sc->name ? sc->name : "";
            std::vector<std::string> &tops = s->tree->tops;
            if (std::find(tops.begin(), tops.end(), name) == tops.end()) tops.push_back(name);
        }
        ScopeFrame f;
        f.prev_len = s->path.size();
        f.has_child = false;
        if (!s->path.empty()) s->path += '.';
        s->path += sc->name ? sc->name : "";
        f.is_obj = s->path == "$object_root" ||
                   s->path.compare(0, sizeof(OBJECT_ROOT) - 1, OBJECT_ROOT) == 0;
        f.is_hidden = path_component(s->path, "$hidden_class");
        f.is_sig = s->sig_scopes.count(s->path) != 0;
        f.var_off = sc->var_start_log_uoff;
        if (!s->stack.empty()) s->stack.back().has_child = true;
        s->stack.push_back(f);
        return 1;
    }
    if (type == FSDB_TREE_CBT_UPSCOPE) {
        if (s->stack.empty()) return 1;
        ScopeFrame f = s->stack.back();
        s->stack.pop_back();
        finish_scope(*s, f, s->path);
        s->path.resize(f.prev_len);
        return 1;
    }
    if (type == FSDB_TREE_CBT_END_TREE) {
        while (!s->stack.empty()) {
            ScopeFrame f = s->stack.back();
            s->stack.pop_back();
            finish_scope(*s, f, s->path);
            s->path.resize(f.prev_len);
        }
        s->path.clear();
        return 1;
    }
    return 1;
}

bool_T dt_cb(fsdbTreeCBType type, void *client, void *data) {
    Tree *t = (Tree *)client;
    if (type == FSDB_TREE_CBT_DT_ENUM3) {
        const fsdbTreeCBDataEnum3 *e = (const fsdbTreeCBDataEnum3 *)data;
        add_enum(*t, e->idcode, e->val_type, e->val_len, e->literal_count,
                 e->literal_arr, e->val_arr);
    } else if (type == FSDB_TREE_CBT_DT_ENUM2) {
        const fsdbTreeCBDataEnum2 *e = (const fsdbTreeCBDataEnum2 *)data;
        add_enum(*t, e->idcode, e->val_type, e->val_len, e->literal_count,
                 e->literal_arr, e->val_arr);
    }
    return 1;  // keep traversing
}

bool_T tree_cb(fsdbTreeCBType type, void *client, void *data) {
    Tree *t = (Tree *)client;
    switch (type) {
    case FSDB_TREE_CBT_BEGIN_TREE:
        t->path.clear();
        t->path_len.clear();
        t->group_prefix.clear();
        t->group_depth = 0;
        t->in_object = false;
        break;
    case FSDB_TREE_CBT_SCOPE: {
        const fsdbTreeCBDataScope *s = (const fsdbTreeCBDataScope *)data;
        if (t->path_len.empty() && !s->is_hidden_scope) {
            std::string name = s->name;
            size_t i = 0;
            while (i < t->tops.size() && t->tops[i] != name) i++;
            if (i == t->tops.size()) t->tops.push_back(name);
        }
        t->path_len.push_back(t->path.size());
        if (!t->path.empty()) t->path += '.';
        t->path += s->name;
        break;
    }
    case FSDB_TREE_CBT_UPSCOPE:
        if (!t->path_len.empty()) {
            t->path.resize(t->path_len.back());
            t->path_len.pop_back();
        }
        break;
    case FSDB_TREE_CBT_STRUCT_BEGIN: {
        const fsdbTreeCBDataStructBegin *g = (const fsdbTreeCBDataStructBegin *)data;
        t->group_depth++;
        t->group_prefix.push_back(g && g->name ? g->name : "");
        break;
    }
    case FSDB_TREE_CBT_RECORD_BEGIN: {
        const fsdbTreeCBDataRecordBegin *g = (const fsdbTreeCBDataRecordBegin *)data;
        t->group_depth++;
        t->group_prefix.push_back(g && g->name ? g->name : "");
        break;
    }
    case FSDB_TREE_CBT_ARRAY_BEGIN:
        t->group_depth++;
        t->group_prefix.push_back("");
        break;
    case FSDB_TREE_CBT_STRUCT_END:
    case FSDB_TREE_CBT_ARRAY_END:
    case FSDB_TREE_CBT_RECORD_END:
        if (t->group_depth > 0) t->group_depth--;
        if (!t->group_prefix.empty()) t->group_prefix.pop_back();
        break;
    case FSDB_TREE_CBT_OBJECT_BEGIN: {
        t->in_object = true;
        const char *name = *(char **)data;
        t->object = name ? name : "";
        t->cls = t->path;
        if (t->cls.compare(0, sizeof OBJECT_ROOT - 1, OBJECT_ROOT) == 0)
            t->cls.erase(0, sizeof OBJECT_ROOT - 1);
        break;
    }
    case FSDB_TREE_CBT_OBJECT_END:
        t->in_object = false;
        t->group_prefix.clear();
        break;
    case FSDB_TREE_CBT_VAR: {
        const fsdbTreeCBDataVar *v = (const fsdbTreeCBDataVar *)data;
        fsdbVarIdcode id = v->u.idcode;
        if (id < 0) break;
        if ((size_t)id >= t->seen.size()) t->seen.resize(id + 1, 0);
        t->seen[id] |= t->in_object ? SEEN_IN_OBJECT : SEEN_OUTSIDE;
        if (v->dtidcode) t->var_dtid[id] = v->dtidcode;
        if (t->in_object) {
            Field f;
            f.object = t->object;
            f.cls = t->cls;
            f.name = field_name(*t, v->name);
            f.id = id;
            f.kind = field_kind(v);
            f.width = var_width(v, f.kind);
            t->fields.push_back(f);
        }
        if (!t->in_object && t->group_depth == 0 && !t->sigs.empty()) {
            std::map<std::string, Sig>::iterator it =
                t->sigs.find(t->path + '.' + strip_range(v->name));
            if (it != t->sigs.end() && it->second.id < 0) {
                it->second.id = id;
                it->second.kind = field_kind(v);
                it->second.width = var_width(v, it->second.kind);
            }
        }
        break;
    }
    default:
        break;
    }
    return 1;  // keep traversing
}

void put_escaped(FILE *out, const char *s) {
    for (; *s; s++) {
        if (*s == '\\') fputs("\\\\", out);
        else if (*s == '\t') fputs("\\t", out);
        else if (*s == '\n') fputs("\\n", out);
        else fputc(*s, out);
    }
}

void put_value(FILE *out, ffrVCTrvsHdl h, const byte_T *p) {
    if (h->ffrGetVarType() == FSDB_VT_STRING) {
        put_escaped(out, (const char *)p);
        return;
    }
    switch (h->ffrGetBytesPerBit()) {
    case FSDB_BYTES_PER_BIT_1B: {
        static const char BIT[] = "01xz";
        uint_T n = h->ffrGetBitSize();
        for (uint_T i = 0; i < n; i++) fputc(p[i] <= FSDB_BT_VCD_Z ? BIT[p[i]] : 'x', out);
        break;
    }
    case FSDB_BYTES_PER_BIT_4B: {
        float f;
        memcpy(&f, p, sizeof f);
        fprintf(out, "%.17g", (double)f);
        break;
    }
    case FSDB_BYTES_PER_BIT_8B: {
        double d;
        memcpy(&d, p, sizeof d);
        fprintf(out, "%.17g", d);
        break;
    }
    default:
        fputc('?', out);
        break;
    }
}

// A field declared only inside Object blocks is read indirectly.
bool is_indirect(const Tree &t, fsdbVarIdcode id) {
    return (size_t)id < t.seen.size() && t.seen[id] == SEEN_IN_OBJECT;
}

// The value h points at; NULL if there is none.
const byte_T *vc_value(ffrVCTrvsHdl h, bool indirect) {
    byte_T *vc = NULL;
    h->ffrGetVC(&vc);
    return vc && indirect ? *(byte_T *const *)vc : vc;
}

void put_field(FILE *out, const Field &f) {
    fprintf(out, "%s\t%s\t%s\t%lld\t%s\t", f.object.c_str(), f.cls.c_str(), f.name.c_str(),
            (long long)f.id, f.kind);
    if (f.width) fprintf(out, "%d\n", f.width);
    else fputs("-\n", out);
}

bool parse_id(const char *s, fsdbVarIdcode *id) {
    char *end;
    errno = 0;
    long long v = strtoll(s, &end, 10);
    if (*s == '\0' || *end != '\0' || errno == ERANGE || v < FSDB_MIN_VAR_IDCODE ||
        v > (long long)INT_MAX)
        return false;
    *id = (fsdbVarIdcode)v;
    return true;
}

// ---- serve

Tick ticks(const fsdbTag64 &t) { return ((Tick)t.H << 32) | t.L; }

Tick xtag_ticks(const fsdbXTag &x, fsdbXTagType type) {
    if (type == FSDB_XTAG_TYPE_HL) return ((Tick)x.hltag.H << 32) | x.hltag.L;
    if (type == FSDB_XTAG_TYPE_L) return (Tick)x.ltag.L;
    return 0;
}

// The value changes of one signal, read on demand: serve never calls
// ffrLoadSignals, and moving a traverse handle makes FsdbReader decompress
// the flush sessions the handle lands in, so a read costs the sessions it
// touches whatever the history before them. (ffrSetViewWindow plus
// ffrLoadSignals loads the same sessions, but gives every change before the
// window the window's start time.) A cursor unloads what it read when it
// goes; serve keeps one cursor per signal at a time.
class Cursor {
  public:
    Cursor(ffrObject *fsdb, const Tree &t, fsdbVarIdcode id)
        : fsdb(fsdb), id(id), h(fsdb->ffrCreateVCTraverseHandle(id)), indirect(is_indirect(t, id)) {}
    ~Cursor() {
        if (h) h->ffrFree();
        fsdb->ffrUnloadSignals(id);
    }
    // To the last value change at or before t; false if there is none, or
    // if t is past the end of the FSDB.
    bool seek(Tick t) {
        fsdbTag64 x;
        x.H = (uint_T)(t >> 32);
        x.L = (uint_T)t;
        return h && h->ffrGotoXTag(&x) == FSDB_RC_SUCCESS;
    }
    // Time of the first value change; it loads the first session, which
    // ffrGotoTheFirstVC on a fresh handle does not.
    bool first_time(Tick *t) {
        fsdbTag64 x;
        if (!h || h->ffrGetMinXTag(&x) != FSDB_RC_SUCCESS) return false;
        *t = ticks(x);
        return true;
    }
    bool first() {
        Tick t;
        return first_time(&t) && h->ffrGotoTheFirstVC() == FSDB_RC_SUCCESS;
    }
    bool next() { return h->ffrGotoNextVC() == FSDB_RC_SUCCESS; }
    bool prev() { return h->ffrGotoPrevVC() == FSDB_RC_SUCCESS; }
    Tick time() {
        fsdbTag64 x;
        h->ffrGetXTag(&x);
        return ticks(x);
    }
    // 0 or 1; -1 for x, z or no value (one-bit signals).
    int level() {
        const byte_T *p = vc_value(h, indirect);
        return p && *p <= FSDB_BT_VCD_1 ? *p : -1;
    }
    bool one_bit() {
        return h && h->ffrGetVarType() != FSDB_VT_STRING &&
               h->ffrGetBytesPerBit() == FSDB_BYTES_PER_BIT_1B && h->ffrGetBitSize() == 1;
    }
    void put(FILE *out) {
        const byte_T *p = vc_value(h, indirect);
        if (p) put_value(out, h, p);
    }

  private:
    ffrObject *fsdb;
    fsdbVarIdcode id;
    ffrVCTrvsHdl h;
    bool indirect;
    Cursor(const Cursor &);
    void operator=(const Cursor &);
};

// Rising edges (0 to 1; x to 1 is none) of c after tick `after`, or from its
// first value change when from_start, up to tick `until`, at most `limit`.
void rising_after(Cursor &c, bool from_start, Tick after, Tick until, size_t limit,
                  std::vector<Tick> &edges) {
    // c starts at the value in effect at `after`, or at the first value
    // change: no edge either way
    if (!((!from_start && c.seek(after)) || c.first())) return;
    int was = c.level();
    while (edges.size() < limit && c.next()) {
        Tick t = c.time();
        if (t > until) break;
        int now = c.level();
        if (was == 0 && now == 1) edges.push_back(t);
        was = now;
    }
}

// The `want`-th rising edge of c before tick `before`; `seen` counts the
// edges found (less than want when there is no such edge). Walks backward
// one change at a time, so a huge want holds no list of edges.
bool nth_rising_before(Cursor &c, Tick before, size_t want, Tick *found, size_t *seen) {
    *seen = 0;
    if (before == 0 || !c.seek(before - 1)) return false;
    Tick t = c.time();
    int now = c.level();
    while (c.prev()) {
        int was = c.level();
        if (was == 0 && now == 1) {
            if (++*seen == want) {
                *found = t;
                return true;
            }
        }
        t = c.time();
        now = was;
    }
    return false;
}

// The `want`-th rising edge of c after tick `after` (or from its first
// change when from_start), up to `until`; see nth_rising_before.
bool nth_rising_after(Cursor &c, bool from_start, Tick after, Tick until, size_t want,
                      Tick *found, size_t *seen) {
    *seen = 0;
    if (!((!from_start && c.seek(after)) || c.first())) return false;
    int was = c.level();
    while (c.next()) {
        Tick t = c.time();
        if (t > until) break;
        int now = c.level();
        if (was == 0 && now == 1) {
            if (++*seen == want) {
                *found = t;
                return true;
            }
        }
        was = now;
    }
    return false;
}

struct Object {
    std::string name, cls;
    std::vector<size_t> rows;  // its fields (indexes into Tree::fields) as the tree gives them
    std::vector<size_t> uniq;  // the first of each field name
};

struct Server {
    ffrObject *fsdb;
    const Tree &t;
    FILE *out;
    const std::vector<std::string> &sig_names;
    Tick begin, end;
    std::vector<Object> objects;  // by (name, class), in tree order
    std::map<std::string, std::vector<size_t> > by_name;
    std::vector<int> owners;  // per idcode: the objects that have it among their uniq fields

    Server(ffrObject *fsdb, const Tree &t, FILE *out, const std::vector<std::string> &sig_names)
        : fsdb(fsdb), t(t), out(out), sig_names(sig_names), begin(0), end(0) {
        fsdbTag64 x;
        if (fsdb->ffrGetMinFsdbTag64(&x) == FSDB_RC_SUCCESS) begin = ticks(x);
        if (fsdb->ffrGetMaxFsdbTag64(&x) == FSDB_RC_SUCCESS) end = ticks(x);
        std::map<std::pair<std::string, std::string>, size_t> at;
        std::vector<std::set<std::string> > names;
        owners.resize(t.seen.size(), 0);
        for (size_t i = 0; i < t.fields.size(); i++) {
            const Field &f = t.fields[i];
            std::pair<std::string, std::string> key(f.object, f.cls);
            std::map<std::pair<std::string, std::string>, size_t>::iterator it = at.find(key);
            if (it == at.end()) {
                it = at.insert(std::make_pair(key, objects.size())).first;
                objects.push_back(Object());
                objects.back().name = f.object;
                objects.back().cls = f.cls;
                names.push_back(std::set<std::string>());
                by_name[f.object].push_back(it->second);
            }
            Object &o = objects[it->second];
            o.rows.push_back(i);
            if (names[it->second].insert(f.name).second) {
                o.uniq.push_back(i);
                owners[f.id]++;
            }
        }
    }

    // Field of o named name, else the one named super.[super. ...]name with
    // the fewest super. prefixes; NULL if there is none.
    const Field *field(const Object &o, const char *name) const {
        const Field *best = NULL;
        int best_depth = 0;
        for (size_t i = 0; i < o.uniq.size(); i++) {
            const Field &f = t.fields[o.uniq[i]];
            const char *s = f.name.c_str();
            int depth = 0;
            for (; strncmp(s, "super.", 6) == 0; s += 6) depth++;
            if (strcmp(s, name) == 0 && (!best || depth < best_depth)) {
                best = &f;
                best_depth = depth;
            }
        }
        return best;
    }

    std::string idcode(const std::string &s, fsdbVarIdcode *id) const {
        if (!parse_id(s.c_str(), id)) return "bad idcode: " + s;
        if (*id > fsdb->ffrGetMaxVarIdcode()) return "no idcode " + s;
        return "";
    }
};

bool parse_tick(const std::string &s, Tick *t) {
    if (s.empty() || s.find_first_not_of("0123456789") != std::string::npos) return false;
    errno = 0;
    *t = strtoull(s.c_str(), NULL, 10);
    return errno == 0;
}

typedef std::vector<std::string> Words;

std::string req_info(Server &s, const Words &w) {
    if (w.size() != 1) return "usage: info";
    fprintf(s.out, "unit\t%s\nbegin\t%llu\nend\t%llu\n", s.fsdb->ffrGetScaleUnit(), s.begin, s.end);
    for (size_t i = 0; i < s.t.tops.size(); i++) fprintf(s.out, "top\t%s\n", s.t.tops[i].c_str());
    for (size_t i = 0; i < s.t.dumpoff.size(); i++)
        fprintf(s.out, "dumpoff\t%llu\t%llu\n", s.t.dumpoff[i].first, s.t.dumpoff[i].second);
    return "";
}

std::string req_sig(Server &s, const Words &w) {
    if (w.size() != 1) return "usage: sig";
    for (size_t i = 0; i < s.sig_names.size(); i++) {
        const std::string &name = s.sig_names[i];
        const Sig &g = s.t.sigs.find(name)->second;
        if (g.id < 0) {
            fprintf(s.out, "%s\t-\n", name.c_str());
            continue;
        }
        fprintf(s.out, "%s\t%lld\t%s\t", name.c_str(), (long long)g.id, g.kind);
        if (g.width) fprintf(s.out, "%d\n", g.width);
        else fputs("-\n", s.out);
    }
    return "";
}

std::string req_objects(Server &s, const Words &w) {
    if (w.size() != 3 || (w[2] != "0" && w[2] != "1")) return "usage: objects CLASS|- 0|1";
    bool any_class = w[1] == "-", born = w[2] == "1";
    for (size_t i = 0; i < s.objects.size(); i++) {
        const Object &o = s.objects[i];
        if (!any_class && o.cls.find(w[1]) == std::string::npos) continue;
        fprintf(s.out, "%s\t%s\t%u\t", o.name.c_str(), o.cls.c_str(), (unsigned)o.uniq.size());
        // born: the earliest change of the fields only this object has (static
        // members share one idcode among all objects of a class)
        bool seen = false;
        Tick first = 0;
        for (size_t j = 0; born && j < o.uniq.size(); j++) {
            fsdbVarIdcode id = s.t.fields[o.uniq[j]].id;
            Tick at;
            if (s.owners[id] != 1) continue;
            Cursor c(s.fsdb, s.t, id);
            if (c.first_time(&at) && (!seen || at < first)) {
                first = at;
                seen = true;
            }
        }
        if (seen) fprintf(s.out, "%llu\n", first);
        else fputs("-\n", s.out);
    }
    return "";
}

std::string req_index(Server &s, const Words &w) {
    if (w.size() < 2) return "usage: index OBJECT...";
    for (size_t i = 1; i < w.size(); i++) {
        std::map<std::string, std::vector<size_t> >::const_iterator it = s.by_name.find(w[i]);
        if (it == s.by_name.end()) continue;
        for (size_t j = 0; j < it->second.size(); j++) {
            const Object &o = s.objects[it->second[j]];
            for (size_t k = 0; k < o.rows.size(); k++) put_field(s.out, s.t.fields[o.rows[k]]);
        }
    }
    return "";
}

std::string req_enums(Server &s, const Words &w) {
    if (w.size() < 2) return "usage: enums IDCODE...";
    for (size_t k = 1; k < w.size(); k++) {
        fsdbVarIdcode id;
        std::string err = s.idcode(w[k], &id);
        if (!err.empty()) return err;
        std::map<fsdbVarIdcode, ushort_T>::const_iterator di = s.t.var_dtid.find(id);
        if (di == s.t.var_dtid.end()) continue;
        std::map<ushort_T, std::vector<EnumVal> >::const_iterator ei = s.t.enums.find(di->second);
        if (ei == s.t.enums.end()) continue;
        for (size_t i = 0; i < ei->second.size(); i++) {
            fprintf(s.out, "%lld\t", (long long)id);
            put_escaped(s.out, ei->second[i].bits.c_str());
            fputc('\t', s.out);
            put_escaped(s.out, ei->second[i].name.c_str());
            fputc('\n', s.out);
        }
    }
    return "";
}

std::string req_uvm(Server &s, const Words &w) {
    if (w.size() != 1) return "usage: uvm";
    for (size_t i = 0; i < s.objects.size(); i++) {
        const Object &o = s.objects[i];
        const Field *name = s.field(o, "m_name");
        if (!name || !s.field(o, "m_parent")) continue;
        fprintf(s.out, "%s\t%s\t", o.name.c_str(), o.cls.c_str());
        Cursor c(s.fsdb, s.t, name->id);
        if (c.seek(s.end)) c.put(s.out);
        fputc('\n', s.out);
    }
    return "";
}

std::string req_vc(Server &s, const Words &w) {
    Tick t0, t1;
    if (w.size() < 4) return "usage: vc T0 T1 IDCODE...";
    if (!parse_tick(w[1], &t0)) return "bad time: " + w[1];
    if (!parse_tick(w[2], &t1)) return "bad time: " + w[2];
    if (t0 > t1) return "window begin " + w[1] + " is after its end " + w[2];
    std::vector<fsdbVarIdcode> ids(w.size() - 3);
    for (size_t i = 0; i < ids.size(); i++) {
        std::string err = s.idcode(w[i + 3], &ids[i]);
        if (!err.empty()) return err;
    }
    // the value in effect at t0 (written at t0 or before), then each change in (t0, t1]
    t0 = std::min(t0, s.end);
    for (size_t i = 0; i < ids.size(); i++) {
        Cursor c(s.fsdb, s.t, ids[i]);
        for (bool ok = c.seek(t0) || c.first(); ok; ok = c.next()) {
            Tick t = c.time();
            if (t > t1) break;
            fprintf(s.out, "%lld\t%llu\t", (long long)ids[i], t);
            c.put(s.out);
            fputc('\n', s.out);
        }
    }
    return "";
}

std::string req_edge(Server &s, const Words &w) {
    fsdbVarIdcode id;
    Tick x;
    if (w.size() != 4) return "usage: edge IDCODE T N";
    std::string err = s.idcode(w[1], &id);
    if (!err.empty()) return err;
    if (!parse_tick(w[2], &x)) return "bad time: " + w[2];
    char *e;
    errno = 0;
    long long n = strtoll(w[3].c_str(), &e, 10);
    if (w[3].empty() || *e != '\0' || errno == ERANGE || n == 0)
        return "bad edge count: " + w[3];
    Cursor c(s.fsdb, s.t, id);
    if (!c.one_bit()) return "idcode " + w[1] + " is not a 1-bit signal";
    size_t want = n > 0 ? (size_t)n : (size_t)(-(n + 1)) + 1;
    Tick found = 0;
    size_t seen = 0;
    bool ok;
    if (n > 0) ok = nth_rising_after(c, false, std::min(x, s.end), s.end, want, &found, &seen);
    else ok = nth_rising_before(c, std::min(x, s.end + 1), want, &found, &seen);
    if (ok) fprintf(s.out, "%llu\n", (unsigned long long)found);
    else fprintf(s.out, "short\t%u\n", (unsigned)seen);
    return "";
}

std::string req_rising(Server &s, const Words &w) {
    fsdbVarIdcode id;
    Tick b, e;
    if (w.size() != 4) return "usage: rising IDCODE B E";
    std::string err = s.idcode(w[1], &id);
    if (!err.empty()) return err;
    if (!parse_tick(w[2], &b)) return "bad time: " + w[2];
    if (!parse_tick(w[3], &e)) return "bad time: " + w[3];
    if (b > e) return "window begin " + w[2] + " is after its end " + w[3];
    Cursor c(s.fsdb, s.t, id);
    if (!c.one_bit()) return "idcode " + w[1] + " is not a 1-bit signal";
    std::vector<Tick> edges;
    // edges at b and later: the ones after the value in effect at b - 1
    rising_after(c, b == 0, b == 0 ? 0 : std::min(b - 1, s.end), e, (size_t)-1, edges);
    for (size_t i = 0; i < edges.size(); i++) fprintf(s.out, "%llu\n", edges[i]);
    return "";
}

typedef std::string (*Request)(Server &, const Words &);

const struct {
    const char *name;
    Request fn;
} REQUESTS[] = {
    {"info", req_info}, {"sig", req_sig},   {"objects", req_objects}, {"index", req_index},
    {"enums", req_enums}, {"uvm", req_uvm}, {"vc", req_vc},           {"edge", req_edge},
    {"rising", req_rising},
};

// Each request is one stdin line of TAB-separated words; the reply is zero or
// more lines of TAB-separated words, then a line holding only ".". A request
// that cannot be answered gets one line "!<TAB>message" before the ".", and
// the next request is served as usual. Times are FSDB ticks, (H << 32) | L.
// Values: a bit string (01xz) for a vector, %.17g for a real, the text
// (escaped: \\, \t, \n) of a string or handle.
//   info                  unit U, begin T, end T, top NAME per top-level scope, dumpoff B E per range
//   sig                   NAME IDCODE KIND WIDTH|- (or NAME -) per --sig NAME
//   objects CLASS|- 0|1   OBJECT CLASS NFIELDS BORN|- for the objects whose class
//                         contains CLASS; BORN (with 1): earliest change of its own fields
//   index OBJECT...       OBJECT CLASS FIELD IDCODE KIND WIDTH|- for each field of
//                         the objects with that FSDB name
//   enums IDCODE...       IDCODE BITS NAME per enum literal of the field's type
//   uvm                   OBJECT CLASS M_NAME for the objects with m_name and m_parent
//   vc T0 T1 IDCODE...    IDCODE TIME VALUE: the value in effect at T0, then each
//                         change in (T0, T1]
//   edge IDCODE T N       TIME of the Nth rising edge after T (N < 0: the -Nth before
//                         T), or short FOUND
//   rising IDCODE B E     TIME of each rising edge in [B, E]
int serve(FILE *out, ffrObject *fsdb, const Tree &t, const std::vector<std::string> &sig_names) {
    Server s(fsdb, t, out, sig_names);
    char *line = NULL;
    size_t cap = 0;
    ssize_t n;
    while ((n = getline(&line, &cap, stdin)) >= 0) {
        if (n > 0 && line[n - 1] == '\n') line[--n] = '\0';
        Words w;
        for (const char *p = line;; p++) {
            const char *tab = strchr(p, '\t');
            w.push_back(tab ? std::string(p, tab) : std::string(p));
            if (!tab) break;
            p = tab;
        }
        std::string err = "unknown request: " + w[0];
        for (size_t i = 0; i < sizeof REQUESTS / sizeof REQUESTS[0]; i++)
            if (w[0] == REQUESTS[i].name) err = REQUESTS[i].fn(s, w);
        if (!err.empty()) {
            fputs("!\t", out);
            put_escaped(out, err.c_str());
            fputc('\n', out);
        }
        fputs(".\n", out);
        if (fflush(out) != 0) break;
    }
    free(line);
    return 0;
}

int usage() {
    fputs("usage: fsdbobj serve FSDB [--sig NAME]...\n", stderr);
    return 2;
}

}  // namespace

int main(int argc, char **argv) {
    if (argc < 3 || strcmp(argv[1], "serve") != 0) return usage();
    std::vector<std::string> sig_names;
    for (int i = 3; i < argc; i += 2) {
        if (strcmp(argv[i], "--sig") != 0 || i + 1 == argc) return usage();
        sig_names.push_back(argv[i + 1]);
    }

    // FsdbReader prints its banner on stdout: keep the real stdout for the
    // replies and point file descriptor 1 at stderr for everything else.
    fflush(stdout);
    int out_fd = dup(1);
    FILE *out = out_fd >= 0 ? fdopen(out_fd, "w") : NULL;
    if (!out || dup2(2, 1) < 0) {
        perror("fsdbobj");
        return 1;
    }

    char *path = argv[2];
    ffrObject *fsdb = ffrObject::ffrIsFSDB(path) ? ffrObject::ffrOpen3(path) : NULL;
    if (!fsdb) {
        fprintf(stderr, "fsdbobj: cannot open %s\n", path);
        return 1;
    }
    Tree t;
    for (size_t i = 0; i < sig_names.size(); i++) t.sigs[sig_names[i]] = Sig();
    if (fsdb->ffrHasScopeTree()) {
        ScopeTreeState sc;
        sc.tree = &t;
        for (size_t i = 0; i < sig_names.size(); i++) {
            size_t dot = sig_names[i].rfind('.');
            if (dot != std::string::npos) sc.sig_scopes.insert(sig_names[i].substr(0, dot));
        }
        fsdb->ffrReadScopeTree2(scope_cb, &sc);
        fsdb->ffrSetTreeCBFunc(tree_cb, &t);
        for (size_t i = 0; i < t.scope_reads.size(); i++) {
            t.path = t.scope_reads[i].path;
            t.path_len.clear();
            t.group_prefix.clear();
            t.in_object = false;
            fsdbLUOff off = t.scope_reads[i].var_off;
            fsdb->ffrReadVarByLogUOff(&off);
        }
    } else {
        fsdb->ffrSetTreeCBFunc(tree_cb, &t);
        fsdb->ffrReadScopeVarTree();
    }
    if (fsdb->ffrHasDataTypeDef()) {
        uint_T blk = 0;
        fsdb->ffrReadDataTypeDefByBlkIdx2(dt_cb, &t, blk);
    }
    if (fsdb->ffrHasDumpOffRange()) {
        uint_T n = 0;
        fsdbDumpOffRange *r = NULL;
        if (fsdb->ffrGetDumpOffRange(n, r) == FSDB_RC_SUCCESS && r) {
            fsdbXTagType xt = fsdb->ffrGetXTagType();
            for (uint_T i = 0; i < n; i++) {
                Tick b = xtag_ticks(r[i].begin, xt), e = xtag_ticks(r[i].end, xt);
                if (e > b) t.dumpoff.push_back(std::make_pair(b, e));
            }
        }
    }

    int rc = serve(out, fsdb, t, sig_names);
    fsdb->ffrClose();
    if (fclose(out) != 0) rc = 1;
    return rc;
}
