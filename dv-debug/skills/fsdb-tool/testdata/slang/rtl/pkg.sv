package cpkg;
  typedef enum logic [1:0] {IDLE, RUN, DONE} st_t;
  typedef struct packed {logic v; logic [6:0] d;} pr_t;
  typedef pr_t pr2_t;
endpackage
