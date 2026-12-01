// fsdbobj: list the SystemVerilog class objects stored in an FSDB and print
// the value changes of their fields, using Synopsys FsdbReader (no license).
//
//   fsdbobj index F         object  class  field  idcode  kind  width
//   fsdbobj vc F ID...      idcode  time  value      (ID "-": read idcodes from stdin)
//
// Output is TSV with a header on stdout; errors go to stderr. An FSDB that
// cannot be opened exits 1; bad usage or an idcode not in the FSDB exits 2.
// Build with build_fsdbobj.sh.
//
// Objects live under the $object_root scope: an OBJECT_BEGIN callback (its
// data starts with the object name) is followed by one VAR callback per field
// until OBJECT_END. Value changes of a field declared only inside Object
// blocks come back from ffrGetVC() indirectly: the returned buffer holds a
// pointer to the value. Static class members are declared once more outside
// any Object block (under $hidden_class) and read like ordinary signals.
#include "ffrAPI.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <string>
#include <vector>

namespace {

enum { SEEN_IN_OBJECT = 1, SEEN_OUTSIDE = 2 };

struct Field {
    std::string object, cls, name;
    fsdbVarIdcode id;
    const char *kind;
    int width;  // bit width for vec fields, 0 otherwise
};

struct Tree {
    bool collect_fields;
    std::vector<std::string> scopes;
    bool in_object;
    std::string object, cls;
    std::vector<Field> fields;
    std::vector<unsigned char> seen;  // per idcode: SEEN_* flags
    Tree() : collect_fields(false), in_object(false) {}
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

bool_T tree_cb(fsdbTreeCBType type, void *client, void *data) {
    Tree *t = (Tree *)client;
    switch (type) {
    case FSDB_TREE_CBT_BEGIN_TREE:
        t->scopes.clear();
        t->in_object = false;
        break;
    case FSDB_TREE_CBT_SCOPE:
        t->scopes.push_back(((fsdbTreeCBDataScope *)data)->name);
        break;
    case FSDB_TREE_CBT_UPSCOPE:
        if (!t->scopes.empty()) t->scopes.pop_back();
        break;
    case FSDB_TREE_CBT_OBJECT_BEGIN: {
        t->in_object = true;
        const char *name = *(char **)data;
        t->object = name ? name : "";
        std::string path;
        for (size_t i = 0; i < t->scopes.size(); i++) {
            if (i) path += '.';
            path += t->scopes[i];
        }
        if (path.compare(0, sizeof OBJECT_ROOT - 1, OBJECT_ROOT) == 0)
            path.erase(0, sizeof OBJECT_ROOT - 1);
        t->cls = path;
        break;
    }
    case FSDB_TREE_CBT_OBJECT_END:
        t->in_object = false;
        break;
    case FSDB_TREE_CBT_VAR: {
        const fsdbTreeCBDataVar *v = (const fsdbTreeCBDataVar *)data;
        fsdbVarIdcode id = v->u.idcode;
        if (id < 0) break;
        if ((size_t)id >= t->seen.size()) t->seen.resize(id + 1, 0);
        t->seen[id] |= t->in_object ? SEEN_IN_OBJECT : SEEN_OUTSIDE;
        if (t->in_object && t->collect_fields) {
            Field f;
            f.object = t->object;
            f.cls = t->cls;
            f.name = strip_range(v->name);
            f.id = id;
            f.kind = field_kind(v);
            f.width = strcmp(f.kind, "vec") ? 0 : abs(v->lbitnum - v->rbitnum) + 1;
            t->fields.push_back(f);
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

int cmd_index(FILE *out, const Tree &t) {
    fputs("object\tclass\tfield\tidcode\tkind\twidth\n", out);
    for (size_t i = 0; i < t.fields.size(); i++) {
        const Field &f = t.fields[i];
        fprintf(out, "%s\t%s\t%s\t%lld\t%s\t", f.object.c_str(), f.cls.c_str(), f.name.c_str(),
                (long long)f.id, f.kind);
        if (f.width) fprintf(out, "%d\n", f.width);
        else fputs("-\n", out);
    }
    return 0;
}

int cmd_vc(FILE *out, ffrObject *fsdb, const Tree &t, const std::vector<fsdbVarIdcode> &ids) {
    for (size_t i = 0; i < ids.size(); i++) fsdb->ffrAddToSignalList(ids[i]);
    fsdb->ffrLoadSignals();
    fputs("idcode\ttime\tvalue\n", out);
    for (size_t i = 0; i < ids.size(); i++) {
        fsdbVarIdcode id = ids[i];
        bool indirect = (size_t)id < t.seen.size() && t.seen[id] == SEEN_IN_OBJECT;
        ffrVCTrvsHdl h = fsdb->ffrCreateVCTraverseHandle(id);
        if (!h) continue;
        if (h->ffrHasIncoreVC()) {
            do {
                fsdbTag64 tag;
                byte_T *vc = NULL;
                h->ffrGetXTag(&tag);
                h->ffrGetVC(&vc);
                const byte_T *p = vc;
                if (p && indirect) p = *(byte_T *const *)vc;
                fprintf(out, "%lld\t%llu\t", (long long)id,
                        ((unsigned long long)tag.H << 32) | tag.L);
                if (p) put_value(out, h, p);
                fputc('\n', out);
            } while (h->ffrGotoNextVC() == FSDB_RC_SUCCESS);
        }
        h->ffrFree();
    }
    return 0;
}

bool parse_id(const char *s, fsdbVarIdcode *id) {
    char *end;
    long long v = strtoll(s, &end, 10);
    if (*s == '\0' || *end != '\0' || v < FSDB_MIN_VAR_IDCODE) return false;
    *id = (fsdbVarIdcode)v;
    return true;
}

int usage() {
    fputs("usage: fsdbobj index FSDB\n       fsdbobj vc FSDB IDCODE... | -\n", stderr);
    return 2;
}

}  // namespace

int main(int argc, char **argv) {
    if (argc < 3) return usage();
    std::string cmd = argv[1];
    if (!(cmd == "index" || (cmd == "vc" && argc >= 4))) return usage();

    std::vector<std::string> words;
    if (cmd == "vc") {
        if (argc == 4 && strcmp(argv[3], "-") == 0) {
            char buf[64];
            while (scanf("%63s", buf) == 1) words.push_back(buf);
        } else {
            for (int i = 3; i < argc; i++) words.push_back(argv[i]);
        }
    }
    std::vector<fsdbVarIdcode> ids;
    for (size_t i = 0; i < words.size(); i++) {
        fsdbVarIdcode id;
        if (!parse_id(words[i].c_str(), &id)) {
            fprintf(stderr, "fsdbobj: bad idcode %s\n", words[i].c_str());
            return 2;
        }
        ids.push_back(id);
    }

    // FsdbReader prints its banner on stdout: keep the real stdout for the
    // TSV and point file descriptor 1 at stderr for everything else.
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
    t.collect_fields = cmd == "index";
    fsdb->ffrSetTreeCBFunc(tree_cb, &t);
    fsdb->ffrReadScopeVarTree();

    int rc;
    if (cmd == "index") {
        rc = cmd_index(out, t);
    } else {
        fsdbVarIdcode max_id = fsdb->ffrGetMaxVarIdcode();
        rc = 0;
        for (size_t i = 0; i < ids.size(); i++) {
            if (ids[i] > max_id) {
                fprintf(stderr, "fsdbobj: no idcode %lld in %s\n", (long long)ids[i], path);
                rc = 2;
            }
        }
        if (rc == 0) rc = cmd_vc(out, fsdb, t, ids);
    }
    fsdb->ffrClose();
    if (fclose(out) != 0) rc = 1;
    return rc;
}
