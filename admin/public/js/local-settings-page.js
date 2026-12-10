(function () {
  function authHeaders(extra) {
    var headers = extra ? Object.assign({}, extra) : {};
    try {
      var raw = localStorage.getItem("admin_user");
      var user = raw ? JSON.parse(raw) : null;
      if (user && user.value) user = typeof user.value === "string" ? JSON.parse(user.value) : user.value;
      var token = localStorage.getItem("admin_token") || (user && user.token) || "";
      if (token) headers.Authorization = "Bearer " + token;
    } catch (e) {}
    return headers;
  }

  function applySettingsMenuCounts() {
    if (!authHeaders().Authorization) return;
    fetch("/local/settings/menu", { credentials: "same-origin", headers: authHeaders() })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        (data.items || []).forEach(function (item) {
          if (item.key !== "withdrawal" && item.key !== "deposit") return;
          document.querySelectorAll('a[href="' + item.path + '"]').forEach(function (link) {
            link.textContent = item.title;
          });
        });
      })
      .catch(function () {});
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", applySettingsMenuCounts);
  } else {
    applySettingsMenuCounts();
  }

  function emptyForm(fields) {
    var form = {};
    (fields || []).forEach(function (field) {
      form[field.key] = field.type === "number" ? "" : (field.options && field.options[0]) || "";
    });
    return form;
  }

  function badgeClass(value) {
    var text = String(value || "").toLowerCase();
    if (text === "active" || text === "approved" || text === "completed" || text === "settled" || text === "yes") return "badge-success";
    if (text === "pending" || text === "upcoming" || text === "open" || text === "live") return "badge-warning";
    if (text === "inactive" || text === "rejected" || text === "locked" || text === "cancelled" || text === "voided") return "badge-danger";
    return "badge-secondary";
  }

  function rowSearchText(row, columns, colKey) {
    return (columns || []).map(function (col) {
      var value = row[colKey(col)];
      return value == null ? "" : String(value);
    }).concat(row._actions || []).join(" ").toLowerCase();
  }

  window.__LocalSettingsPage = {
    name: "LocalSettingsPage",
    data: function () {
      return {
        loading: true,
        saving: false,
        title: "Settings",
        desc: "",
        columns: [],
        rows: [],
        fields: [],
        extraActions: [],
        privilegeOptions: [],
        canAdd: false,
        error: "",
        notice: "",
        showForm: false,
        editingId: "",
        form: {},
        filter: "",
        perPage: 25,
        currentPage: 1,
        pageOptions: [25, 50, 75, 100, 125, 150],
        sortKey: "",
        sortDir: "asc",
        layout: "",
        users: [],
        selectedUser: "",
        groups: [],
        inherited: false,
        currentBalance: "",
        canCredit: false,
        addAmount: "",
        addRemark: "",
      };
    },
    watch: {
      $route: function () {
        this.loadPage();
      },
      filter: function () {
        this.currentPage = 1;
      },
      perPage: function () {
        this.currentPage = 1;
      },
    },
    computed: {
      filteredRows: function () {
        var query = String(this.filter || "").trim().toLowerCase();
        var self = this;
        if (!query) return this.rows || [];
        return (this.rows || []).filter(function (row) {
          return rowSearchText(row, self.columns, self.colKey).indexOf(query) >= 0;
        });
      },
      sortedRows: function () {
        var rows = this.filteredRows.slice();
        var key = this.sortKey;
        if (!key) return rows;
        var dir = this.sortDir === "desc" ? -1 : 1;
        rows.sort(function (a, b) {
          var av = a[key];
          var bv = b[key];
          if (av == null) av = "";
          if (bv == null) bv = "";
          var an = parseFloat(av);
          var bn = parseFloat(bv);
          if (!isNaN(an) && !isNaN(bn) && String(av).trim() !== "" && String(bv).trim() !== "") {
            return (an - bn) * dir;
          }
          return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: "base" }) * dir;
        });
        return rows;
      },
      totalRows: function () {
        return this.sortedRows.length;
      },
      totalPages: function () {
        return Math.max(1, Math.ceil(this.totalRows / this.perPage) || 1);
      },
      pageStart: function () {
        if (!this.totalRows) return 0;
        return (this.currentPage - 1) * this.perPage + 1;
      },
      pageEnd: function () {
        return Math.min(this.totalRows, this.currentPage * this.perPage);
      },
      pagedRows: function () {
        var start = (this.currentPage - 1) * this.perPage;
        return this.sortedRows.slice(start, start + this.perPage);
      },
      pageList: function () {
        var pages = [];
        var total = this.totalPages;
        var current = this.currentPage;
        var start = Math.max(1, current - 2);
        var end = Math.min(total, start + 4);
        start = Math.max(1, end - 4);
        for (var i = start; i <= end; i++) pages.push(i);
        return pages;
      },
      hasActions: function () {
        return (this.rows || []).some(function (row) { return row._actions && row._actions.length; });
      },
    },
    mounted: function () {
      this.loadPage();
    },
    methods: {
      pageKey: function () {
        return (this.$route.params && this.$route.params.page) || "";
      },
      applyPayload: function (data) {
        this.title = data.title || "Settings";
        this.desc = data.desc || "";
        this.columns = data.columns || [];
        this.rows = data.rows || [];
        this.fields = data.fields || [];
        this.canAdd = !!data.canAdd;
        this.extraActions = data.extraActions || [];
        this.privilegeOptions = data.privilegeOptions || [];
        this.notice = data.notice || data.msg || "";
        this.layout = data.layout || "";
        this.users = data.users || [];
        this.selectedUser = data.selectedUser || "";
        this.groups = data.groups || [];
        this.inherited = !!data.inherited;
        this.currentBalance = data.currentBalance || "";
        this.canCredit = !!data.canCredit;
        this.addAmount = "";
        this.addRemark = "";
        this.currentPage = 1;
        this.filter = "";
        this.sortKey = "";
        this.sortDir = "asc";
      },
      loadPage: function () {
        var self = this;
        this.loading = true;
        this.error = "";
        this.notice = "";
        this.showForm = false;
        fetch("/local/settings/" + encodeURIComponent(this.pageKey()), { credentials: "same-origin", headers: authHeaders() })
          .then(function (res) { return res.json(); })
          .then(function (data) {
            self.applyPayload(data);
            self.loading = false;
            applySettingsMenuCounts();
          })
          .catch(function () {
            self.error = "Unable to load settings data.";
            self.loading = false;
          });
      },
      openCreate: function () {
        this.editingId = "";
        this.form = emptyForm(this.fields);
        this.form.image_data = "";
        this.showForm = true;
      },
      openEdit: function (row) {
        var form = emptyForm(this.fields);
        this.fields.forEach(function (field) {
          form[field.key] = row[field.key] == null ? "" : row[field.key];
        });
        form.image_data = "";
        this.editingId = row.id;
        this.form = form;
        this.showForm = true;
      },
      closeForm: function () {
        this.showForm = false;
      },
      togglePcode: function (code) {
        var current = String(this.form.pcode || "").split(",").map(function (item) { return item.trim(); }).filter(Boolean);
        var index = current.indexOf(code);
        if (index >= 0) current.splice(index, 1);
        else current.push(code);
        this.form.pcode = current.join(",");
      },
      hasPcode: function (code) {
        return String(this.form.pcode || "").split(",").map(function (item) { return item.trim(); }).indexOf(code) >= 0;
      },
      postAction: function (action, row, extra) {
        var self = this;
        var payload = Object.assign({ action: action, id: row && row.id }, extra || {});
        this.saving = true;
        this.error = "";
        fetch("/local/settings/" + encodeURIComponent(this.pageKey()), {
          method: "POST",
          credentials: "same-origin",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(payload),
        })
          .then(function (res) { return res.json(); })
          .then(function (data) {
            self.saving = false;
            if (data.status && data.status >= 400) {
              self.error = data.msg || "Action failed";
              return;
            }
            self.applyPayload(data);
            self.showForm = false;
            applySettingsMenuCounts();
          })
          .catch(function () {
            self.saving = false;
            self.error = "Unable to save changes.";
          });
      },
      saveForm: function () {
        var field;
        var missing = (this.fields || []).some(function (item) {
          field = item;
          if (!item.required || item.type === "file") return false;
          var value = this.form[item.key];
          return value == null || String(value).trim() === "";
        }, this);
        if (missing) {
          this.error = "Please fill in " + (field && field.label ? field.label : "required fields");
          return;
        }
        var fileField = (this.fields || []).filter(function (item) { return item.type === "file"; })[0];
        if (fileField && !this.editingId && !this.form.image_data && !this.form[fileField.key]) {
          this.error = "Please upload a banner image";
          return;
        }
        this.postAction(this.editingId ? "update" : "create", { id: this.editingId }, { data: this.form });
      },
      runAction: function (action, row) {
        if (action === "edit") return this.openEdit(row);
        if (action === "delete" && !window.confirm("Delete this record?")) return;
        if (action === "purge") {
          var who = (row && row.username) || "this user";
          if (!window.confirm(
            "Permanently delete " + who + "?\n\n" +
            "The account plus its bets, ledger entries, money requests, game access and activity logs will be removed.\n" +
            "This cannot be undone."
          )) return;
          if (window.prompt("Type the username \"" + who + "\" to confirm") !== who) return;
        }
        if (action === "settle" && !window.confirm("Settle this bet from the finished round result?")) return;
        if (action === "settle-all" && !window.confirm("Settle every open bet that already has a result?")) return;
        if (action === "won" && !window.confirm("Mark this bet won? Profit is added and exposure is cleared.")) return;
        if (action === "lost" && !window.confirm("Mark this bet lost? The stake is deducted and exposure is cleared.")) return;
        if (action === "void" && !window.confirm(this.pageKey() === "open-bets"
          ? "Void this bet? Exposure is cleared and the stake is not lost."
          : "Void this bet? Open bets will be refunded.")) return;
        if (action === "reject" && !window.confirm("Reject this request?")) return;
        if (action === "approve" && !window.confirm("Approve this request and update the user ledger?")) return;
        if (action === "declare") {
          var result = window.prompt("Enter result", (row && row.result) || "");
          if (result == null) return;
          return this.postAction(action, row, { result: result, data: Object.assign({}, row, { result: result }) });
        }
        if (action === "flag") {
          var reason = window.prompt("Flag reason", "Suspicious bet");
          if (reason == null) return;
          return this.postAction(action, row, { reason: reason });
        }
        this.postAction(action, row || {}, row ? {} : {});
      },
      colLabel: function (col) {
        return typeof col === "string" ? col : col.label || col.key;
      },
      colKey: function (col) {
        return typeof col === "string" ? col : col.key;
      },
      isImage: function (col) {
        return typeof col === "object" && col.image;
      },
      isBadge: function (col) {
        return typeof col === "object" && col.badge;
      },
      toggleSort: function (col) {
        var key = this.colKey(col);
        if (this.sortKey === key) {
          this.sortDir = this.sortDir === "asc" ? "desc" : "asc";
        } else {
          this.sortKey = key;
          this.sortDir = "asc";
        }
      },
      goPage: function (page) {
        if (page < 1 || page > this.totalPages) return;
        this.currentPage = page;
      },
      actionLabel: function (action) {
        return ({
          edit: "Edit",
          delete: "Delete",
          purge: "Delete permanently",
          toggle: "On/Off",
          approve: "Approve",
          reject: "Reject",
          enable: "Enable",
          disable: "Disable",
          betlock: "Lock bets",
          betunlock: "Unlock bets",
          declare: "Declare",
          flag: "Flag",
          clear: "Clear",
          void: "Void",
          settle: "Settle",
          won: "Won",
          lost: "Lost",
        })[action] || action;
      },
      changeGameUser: function () {
        this.postAction("load", { id: "" }, { username: this.selectedUser });
      },
      toggleGame: function (item) {
        item.allowed = !item.allowed;
      },
      setGroup: function (group, allowed) {
        (group.items || []).forEach(function (item) {
          if (item.active !== false) item.allowed = allowed;
        });
      },
      saveGameAccess: function () {
        var games = [];
        this.groups.forEach(function (group) {
          (group.items || []).forEach(function (item) {
            games.push({ scope: item.scope, code: item.code, allowed: !!item.allowed });
          });
        });
        this.postAction("save", { id: "" }, { username: this.selectedUser, games: games });
      },
      submitAddBalance: function () {
        var amount = Number(this.addAmount);
        if (!(amount > 0)) {
          this.error = "Enter a valid amount";
          return;
        }
        this.postAction("credit", { id: "" }, { amount: amount, remark: this.addRemark || "" });
      },
      actionClass: function (action) {
        if (action === "purge") return "btn-danger";
        if (action === "delete" || action === "reject" || action === "void" || action === "disable" || action === "betlock") return "btn-danger";
        if (action === "approve" || action === "enable" || action === "declare" || action === "won") return "btn-success";
        if (action === "lost") return "btn-danger";
        if (action === "settle") return "btn-primary";
        if (action === "toggle" || action === "flag") return "btn-warning";
        return "btn-secondary";
      },
    },
    render: function (h) {
      var self = this;
      if (this.layout === "add-balance") {
        var historyHead = (this.columns || []).map(function (col) {
          return h("th", self.colLabel(col));
        });
        var historyBody = (this.rows || []).map(function (row) {
          return h("tr", (self.columns || []).map(function (col) {
            var value = row[self.colKey(col)];
            return h("td", value == null ? "" : String(value));
          }));
        });
        return h("div", { staticClass: "p-1 local-settings-page" }, [
          h("div", { staticClass: "page-title-box" }, [h("h4", { staticClass: "mb-0 font-size-18" }, this.title)]),
          h("div", { staticClass: "card" }, [
            h("div", { staticClass: "card-body" }, [
              this.desc ? h("p", { staticClass: "text-muted" }, this.desc) : null,
              this.notice ? h("div", { staticClass: "alert alert-info py-2" }, this.notice) : null,
              this.error ? h("div", { staticClass: "alert alert-danger py-2" }, this.error) : null,
              h("p", { staticClass: "mb-3" }, ["Current balance: ", h("strong", this.currentBalance || "0.00")]),
              this.canCredit ? h("div", { staticClass: "form-row align-items-end" }, [
                h("div", { staticClass: "form-group col-md-3" }, [
                  h("label", "Amount"),
                  h("input", {
                    staticClass: "form-control",
                    attrs: { type: "number", min: "0.01", step: "0.01" },
                    domProps: { value: this.addAmount },
                    on: { input: function (event) { self.addAmount = event.target.value; } },
                  }),
                ]),
                h("div", { staticClass: "form-group col-md-5" }, [
                  h("label", "Remark"),
                  h("input", {
                    staticClass: "form-control",
                    attrs: { type: "text", maxlength: "250" },
                    domProps: { value: this.addRemark },
                    on: { input: function (event) { self.addRemark = event.target.value; } },
                  }),
                ]),
                h("div", { staticClass: "form-group col-md-2" }, [
                  h("button", {
                    staticClass: "btn btn-primary",
                    attrs: { disabled: this.saving },
                    on: { click: this.submitAddBalance },
                  }, this.saving ? "Saving..." : "Add balance"),
                ]),
              ]) : null,
              historyHead.length ? h("div", { staticClass: "table-responsive mt-3" }, [
                h("table", { staticClass: "table table-sm table-striped" }, [
                  h("thead", [h("tr", historyHead)]),
                  h("tbody", historyBody.length ? historyBody : [h("tr", [h("td", { attrs: { colspan: String(historyHead.length) } }, "No system credits yet")])]),
                ]),
              ]) : null,
            ].filter(Boolean)),
          ]),
        ]);
      }
      if (this.layout === "game-access") {
        var groups = (this.groups || []).map(function (group) {
          return h("div", { staticClass: "local-game-group mb-4" }, [
            h("div", { staticClass: "d-flex justify-content-between align-items-center mb-2" }, [
              h("h5", { staticClass: "mb-0" }, group.title),
              h("div", [
                h("button", { staticClass: "btn btn-xs btn-success mr-1", on: { click: function () { self.setGroup(group, true); } } }, "Allow all"),
                h("button", { staticClass: "btn btn-xs btn-outline-danger", on: { click: function () { self.setGroup(group, false); } } }, "Block all"),
              ]),
            ]),
            h("div", { staticClass: "local-game-grid" }, (group.items || []).map(function (item) {
              return h("label", { class: ["local-game-check", item.active === false ? "is-inactive" : "", item.allowed ? "is-on" : ""] }, [
                h("input", {
                  attrs: { type: "checkbox", disabled: item.active === false },
                  domProps: { checked: !!item.allowed },
                  on: { change: function () { self.toggleGame(item); } },
                }),
                " " + item.name,
              ]);
            })),
          ]);
        });
        return h("div", { staticClass: "p-1 local-settings-page" }, [
          h("div", { staticClass: "page-title-box" }, [h("h4", { staticClass: "mb-0 font-size-18" }, this.title)]),
          h("div", { staticClass: "card" }, [
            h("div", { staticClass: "card-body" }, [
              this.desc ? h("p", { staticClass: "text-muted" }, this.desc) : null,
              this.notice ? h("div", { staticClass: "alert alert-success py-2" }, this.notice) : null,
              this.error ? h("div", { staticClass: "alert alert-danger py-2" }, this.error) : null,
              this.inherited ? h("div", { staticClass: "alert alert-info py-2" }, "This user is inheriting access from their upline. Save to set a custom list.") : null,
              this.loading ? h("p", "Loading...") : null,
              !this.loading ? h("div", { staticClass: "form-group d-flex align-items-center" }, [
                h("label", { staticClass: "mb-0 mr-2" }, "User"),
                h("select", {
                  staticClass: "form-control",
                  style: { maxWidth: "320px" },
                  domProps: { value: this.selectedUser },
                  on: {
                    change: function (event) {
                      self.selectedUser = event.target.value;
                      self.changeGameUser();
                    },
                  },
                }, this.users.map(function (user) {
                  return h("option", { attrs: { value: user.username } }, user.label);
                })),
                h("button", {
                  staticClass: "btn btn-primary ml-2",
                  attrs: { disabled: this.saving || !this.selectedUser },
                  on: { click: this.saveGameAccess },
                }, this.saving ? "Saving..." : "Save access"),
              ]) : null,
              !this.loading ? groups : null,
            ].filter(Boolean)),
          ]),
        ]);
      }
      var toolbar = [];
      if (this.canAdd) {
        toolbar.push(h("button", {
          staticClass: "btn btn-sm btn-primary",
          on: { click: this.openCreate },
        }, "Add"));
      }
      this.extraActions.forEach(function (item) {
        toolbar.push(h("button", {
          staticClass: "btn btn-sm btn-outline-primary ml-2",
          on: { click: function () { self.runAction(item.action); } },
        }, item.label));
      });

      var head = (this.columns || []).map(function (col) {
        var key = self.colKey(col);
        var sorted = self.sortKey === key;
        return h("th", {
          staticClass: "sorting" + (sorted ? " sorting_" + self.sortDir : ""),
          on: { click: function () { self.toggleSort(col); } },
        }, self.colLabel(col));
      });
      if (this.hasActions) head.push(h("th", "Action"));

      var body = this.pagedRows.map(function (row) {
        var cells = self.columns.map(function (col) {
          var key = self.colKey(col);
          var value = row[key];
          if (self.isImage(col) && value) {
            return h("td", [h("img", { staticClass: "local-settings-thumb", attrs: { src: value, alt: "" } })]);
          }
          if (self.isBadge(col)) {
            return h("td", [h("span", { staticClass: "badge " + badgeClass(value) }, value == null ? "" : String(value))]);
          }
          return h("td", value == null ? "" : String(value));
        });
        if (self.hasActions) {
          cells.push(h("td", { staticClass: "local-settings-actions" }, (row._actions || []).map(function (action) {
            return h("button", {
              staticClass: "btn btn-xs " + self.actionClass(action),
              on: { click: function () { self.runAction(action, row); } },
            }, self.actionLabel(action));
          })));
        }
        return h("tr", cells);
      });

      var formFields = (this.fields || []).map(function (field) {
        if (field.type === "pcode") {
          return h("div", { staticClass: "form-group" }, [
            h("label", field.label),
            h("div", { staticClass: "local-settings-pcodes" }, self.privilegeOptions.map(function (opt) {
              return h("label", { staticClass: "local-settings-check" }, [
                h("input", {
                  attrs: { type: "checkbox" },
                  domProps: { checked: self.hasPcode(opt.code) },
                  on: { change: function () { self.togglePcode(opt.code); } },
                }),
                " " + (opt.label || opt.code),
              ]);
            })),
          ]);
        }
        if (field.type === "select") {
          return h("div", { staticClass: "form-group" }, [
            h("label", field.label),
            h("select", {
              staticClass: "form-control",
              domProps: { value: self.form[field.key] },
              on: { change: function (event) { self.form[field.key] = event.target.value; } },
            }, (field.options || []).map(function (opt) {
              return h("option", { attrs: { value: opt } }, opt);
            })),
          ]);
        }
        if (field.type === "file") {
          var preview = self.form.image_data || self.form[field.key];
          return h("div", { staticClass: "form-group" }, [
            h("label", field.label + (field.required && !self.editingId ? " *" : "")),
            preview ? h("div", { staticClass: "mb-2" }, [
              h("img", { staticClass: "local-settings-banner-preview", attrs: { src: preview, alt: "Banner preview" } }),
            ]) : null,
            h("input", {
              staticClass: "form-control-file",
              attrs: {
                type: "file",
                accept: field.accept || "image/png,image/jpeg,image/gif,image/webp",
              },
              on: {
                change: function (event) {
                  var file = event.target.files && event.target.files[0];
                  if (!file) return;
                  if (file.size > 4 * 1024 * 1024) {
                    self.error = "Image is too large (max 4 MB)";
                    event.target.value = "";
                    return;
                  }
                  var reader = new FileReader();
                  reader.onload = function () {
                    self.$set(self.form, "image_data", reader.result);
                    self.error = "";
                  };
                  reader.readAsDataURL(file);
                },
              },
            }),
            h("small", { staticClass: "form-text text-muted" }, "JPG, PNG, GIF or WEBP. Max 4 MB."),
          ]);
        }
        return h("div", { staticClass: "form-group" }, [
          h("label", field.label),
          h("input", {
            staticClass: "form-control",
            attrs: { type: field.type === "number" ? "number" : "text" },
            domProps: { value: self.form[field.key] },
            on: { input: function (event) { self.form[field.key] = event.target.value; } },
          }),
        ]);
      });

      var modal = this.showForm ? h("div", { staticClass: "local-settings-modal" }, [
        h("div", { staticClass: "local-settings-dialog card" }, [
          h("div", { staticClass: "card-body" }, [
            h("h5", this.editingId ? "Edit" : "Add"),
            formFields,
            h("div", { staticClass: "text-right" }, [
              h("button", { staticClass: "btn btn-light mr-2", on: { click: this.closeForm } }, "Cancel"),
              h("button", {
                staticClass: "btn btn-primary",
                attrs: { disabled: this.saving },
                on: { click: this.saveForm },
              }, this.saving ? "Saving..." : "Save"),
            ]),
          ]),
        ]),
      ]) : null;

      var lengthControl = h("div", { staticClass: "col-sm-12 col-md-6" }, [
        h("div", { staticClass: "dataTables_length", attrs: { id: "tickets-table_length" } }, [
          h("label", { staticClass: "d-inline-flex align-items-center" }, [
            "Show\u00a0",
            h("select", {
              staticClass: "custom-select custom-select-sm form-control form-control-sm mx-1",
              domProps: { value: String(this.perPage) },
              on: {
                change: function (event) {
                  self.perPage = Number(event.target.value);
                },
              },
            }, this.pageOptions.map(function (opt) {
              return h("option", { attrs: { value: String(opt) } }, String(opt));
            })),
            "\u00a0entries",
          ]),
        ]),
      ]);

      var searchControl = h("div", { staticClass: "col-sm-12 col-md-6 text-right" }, [
        h("div", { staticClass: "dataTables_filter text-md-right", attrs: { id: "tickets-table_filter" } }, [
          h("label", { staticClass: "d-inline-flex align-items-center" }, [
            h("input", {
              staticClass: "form-control form-control-sm ml-2",
              attrs: { type: "search", placeholder: "Search..." },
              domProps: { value: this.filter },
              on: {
                input: function (event) {
                  self.filter = event.target.value;
                },
              },
            }),
          ]),
        ]),
      ]);

      var info = h("div", { staticClass: "col-sm-12 col-md-5" }, [
        h("div", { staticClass: "dataTables_info" },
          this.totalRows
            ? ("Showing " + this.pageStart + " to " + this.pageEnd + " of " + this.totalRows + " entries")
            : "Showing 0 to 0 of 0 entries"
        ),
      ]);

      var pagerItems = [
        h("li", { class: ["page-item", "previous", this.currentPage <= 1 ? "disabled" : ""] }, [
          h("a", {
            staticClass: "page-link",
            attrs: { href: "javascript:void(0)" },
            on: { click: function () { self.goPage(self.currentPage - 1); } },
          }, "Previous"),
        ]),
      ];
      this.pageList.forEach(function (page) {
        pagerItems.push(h("li", { class: ["page-item", page === self.currentPage ? "active" : ""] }, [
          h("a", {
            staticClass: "page-link",
            attrs: { href: "javascript:void(0)" },
            on: { click: function () { self.goPage(page); } },
          }, String(page)),
        ]));
      });
      pagerItems.push(h("li", { class: ["page-item", "next", this.currentPage >= this.totalPages ? "disabled" : ""] }, [
        h("a", {
          staticClass: "page-link",
          attrs: { href: "javascript:void(0)" },
          on: { click: function () { self.goPage(self.currentPage + 1); } },
        }, "Next"),
      ]));

      var pager = h("div", { staticClass: "col-sm-12 col-md-7" }, [
        h("div", { staticClass: "dataTables_paginate paging_simple_numbers float-right" }, [
          h("ul", { staticClass: "pagination pagination-rounded mb-0" }, pagerItems),
        ]),
      ]);

      return h("div", { staticClass: "p-1 local-settings-page" }, [
        h("div", { staticClass: "page-title-box d-flex justify-content-between align-items-center" }, [
          h("h4", { staticClass: "mb-0 font-size-18" }, this.title),
          h("div", toolbar),
        ]),
        h("div", { staticClass: "card" }, [
          h("div", { staticClass: "card-body" }, [
            this.desc ? h("p", { staticClass: "text-muted mb-3" }, this.desc) : null,
            this.notice ? h("div", { staticClass: "alert alert-success py-2" }, this.notice) : null,
            this.error ? h("div", { staticClass: "alert alert-danger py-2" }, this.error) : null,
            this.loading ? h("p", "Loading...") : null,
            !this.loading ? h("div", { staticClass: "dataTables_wrapper dt-bootstrap4 no-footer" }, [
              h("div", { staticClass: "row mb-2" }, [lengthControl, searchControl]),
              h("div", { staticClass: "table-responsive mb-0" }, [
                h("table", {
                  staticClass: "table table-striped table-bordered no-footer mb-0",
                  attrs: { id: "settingsListTbl", width: "100%" },
                }, [
                  h("thead", [h("tr", head)]),
                  h("tbody", body.length ? body : [
                    h("tr", [h("td", { attrs: { colspan: String(head.length || 1) }, staticClass: "text-center" }, "No records found.")]),
                  ]),
                ]),
              ]),
              h("div", { staticClass: "row pt-3" }, [info, pager]),
            ]) : null,
          ].filter(Boolean)),
        ]),
        modal,
      ]);
    },
  };
})();
