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

  function request(url, body) {
    var opts = { credentials: "same-origin", headers: authHeaders({ "Content-Type": "application/json" }) };
    if (body) {
      opts.method = "POST";
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (res) { return res.json(); });
  }

  function fieldValue(field, value) {
    if (value == null || value === "") {
      if (field.nullable) return field.type === "number" ? "No limit" : "All";
      return "—";
    }
    if (field.type === "boolean") return value ? "Yes" : "No";
    return String(value).replace(/_/g, " ");
  }

  window.__WithdrawWageringPage = {
    name: "WithdrawWagering",
    data: function () {
      return {
        loading: true,
        busy: false,
        error: "",
        notice: "",
        action: "REGISTER",
        username: "",
        currencyCode: "INR",
        effectiveFrom: "",
        ruleTypes: [],
        definitions: {},
        selected: "deposit",
        showInactive: false,
        rows: [],
        rulesLoading: false,
        rulesFailed: false,
        editing: null,
        form: {},
        errors: {},
        lookups: { sports: [], gameTypes: [], casinos: [] },
      };
    },
    mounted: function () {
      this.load();
    },
    methods: {
      load: function () {
        var self = this;
        this.loading = true;
        this.error = "";
        request("/local/wagering/pageload")
          .then(function (data) {
            if (!data || data.status !== 200) {
              self.error = (data && data.msg) || "Unable to load wagering. Please try again later.";
              self.loading = false;
              return;
            }
            self.action = data.action || "REGISTER";
            self.username = data.username || "";
            self.currencyCode = data.currencyCode || "INR";
            self.effectiveFrom = data.effectiveFrom || "";
            self.ruleTypes = data.ruleTypes || [];
            self.definitions = data.definitions || {};
            self.loading = false;
            if (self.action === "RULES") self.loadRules();
          })
          .catch(function () {
            self.loading = false;
            self.error = "Unable to load wagering. Please try again later.";
          });
      },
      toggle: function (event) {
        var on = event.target.checked;
        var self = this;
        this.busy = true;
        this.error = "";
        this.notice = "";
        var call = this.action === "REGISTER"
          ? request("/local/wagering/register", {})
          : request("/local/wagering/activate", { isActive: on });
        call.then(function (data) {
          self.busy = false;
          if (!data || data.status !== 200) {
            self.error = (data && data.msg) || "Unable to complete the wagering request. Please try again later.";
            event.target.checked = self.action === "RULES";
            return;
          }
          self.notice = data.msg || "";
          self.action = data.action || self.action;
          self.effectiveFrom = data.effectiveFrom || self.effectiveFrom;
          if (self.action === "RULES") self.loadRules();
          else self.rows = [];
        }).catch(function () {
          self.busy = false;
          self.error = "Unable to complete the wagering request. Please try again later.";
          event.target.checked = self.action === "RULES";
        });
      },
      definition: function () {
        return this.definitions[this.selected] || { label: this.selected, fields: [] };
      },
      selectTab: function (type) {
        if (this.editing) return;
        this.selected = type;
        this.loadRules();
      },
      loadRules: function () {
        var self = this;
        var type = this.selected;
        this.rulesLoading = true;
        this.rulesFailed = false;
        request("/local/wagering/rules", { ruleType: type, includeInactive: this.showInactive })
          .then(function (data) {
            if (self.selected !== type) return;
            self.rulesLoading = false;
            if (!data || data.status !== 200) {
              self.rulesFailed = true;
              self.error = (data && data.msg) || "Unable to load rules. Please retry.";
              return;
            }
            self.rows = data.rows || [];
          })
          .catch(function () {
            if (self.selected !== type) return;
            self.rulesLoading = false;
            self.rulesFailed = true;
            self.error = "Unable to load rules. Please retry.";
          });
      },
      ensureLookups: function () {
        var self = this;
        ["sports", "gameTypes", "casinos"].forEach(function (name) {
          if (self.lookups[name].length) return;
          request("/local/wagering/lookups/" + name).then(function (data) {
            if (data && data.status === 200) self.lookups[name] = data.options || [];
          }).catch(function () {});
        });
      },
      openForm: function (row) {
        this.ensureLookups();
        this.editing = row;
        this.errors = {};
        this.form = Object.assign({ id: row.id }, row);
      },
      closeForm: function () {
        this.editing = null;
        this.form = {};
        this.errors = {};
      },
      save: function () {
        var self = this;
        this.busy = true;
        this.errors = {};
        request("/local/wagering/rule", Object.assign({ ruleType: this.selected }, this.form))
          .then(function (data) {
            self.busy = false;
            if (!data || data.status !== 200) {
              self.errors = (data && data.errors) || {};
              self.error = (data && data.msg) || "Unable to save the rule. Please try again later.";
              return;
            }
            self.notice = data.msg || "Rule saved";
            self.error = "";
            self.closeForm();
            self.loadRules();
          })
          .catch(function () {
            self.busy = false;
            self.error = "Unable to save the rule. Please try again later.";
          });
      },
      changeStatus: function (row) {
        var next = !row.isActive;
        var verb = next ? "Activate" : "Deactivate";
        if (!window.confirm(verb + " this rule? This changes whether the rule affects wagering.")) return;
        var self = this;
        this.busy = true;
        request("/local/wagering/rule-status", { ruleType: this.selected, ruleId: row.id, isActive: next })
          .then(function (data) {
            self.busy = false;
            if (!data || data.status !== 200) {
              self.error = (data && data.msg) || "Unable to change rule status. Please try again later.";
              return;
            }
            self.notice = data.msg || "";
            self.error = "";
            self.loadRules();
          })
          .catch(function () {
            self.busy = false;
            self.error = "Unable to change rule status. Please try again later.";
          });
      },
    },
    render: function (h) {
      var self = this;
      var active = this.action === "RULES";
      var switchable = this.action === "REGISTER" || this.action === "ACTIVATE" || this.action === "RULES";
      var status = h("div", { staticClass: "card mb-2" }, [
        h("div", { staticClass: "card-body py-2 d-flex align-items-center flex-wrap" }, [
          this.loading || this.busy ? h("p", { staticClass: "mb-0 mr-3" }, "Loading…") : null,
          switchable && !this.loading ? h("span", { staticClass: "font-weight-bold mr-3" }, "Wagering status") : null,
          switchable && !this.loading ? h("label", { staticClass: "mb-0 d-flex align-items-center" }, [
            h("input", {
              attrs: { type: "checkbox", disabled: this.busy },
              domProps: { checked: active },
              on: { change: this.toggle },
            }),
            h("span", { staticClass: "ml-2" }, active ? "Active" : "Inactive"),
          ]) : null,
          this.error ? h("button", {
            staticClass: "btn btn-primary ml-3",
            attrs: { type: "button", disabled: this.busy },
            on: { click: function () { self.load(); } },
          }, "Retry") : null,
        ]),
      ]);

      var rules = null;
      if (active && !this.loading) {
        var def = this.definition();
        var tabs = this.ruleTypes.map(function (type) {
          var meta = self.definitions[type] || { label: type };
          return h("li", { key: type, staticClass: "nav-item" }, [
            h("button", {
              staticClass: "nav-link" + (self.selected === type ? " active" : ""),
              attrs: { type: "button" },
              on: { click: function () { self.selectTab(type); } },
            }, meta.label),
          ]);
        });
        var head = [
          h("th", { attrs: { scope: "col" } }, "Status"),
        ].concat((def.fields || []).map(function (field) {
          return h("th", { key: field.key, attrs: { scope: "col" } }, field.label);
        })).concat([h("th", { attrs: { scope: "col" } }, "Actions")]);
        var body = this.rows.map(function (row) {
          var cells = [h("td", [h("span", {
            staticClass: "badge " + (row.isActive ? "badge-success" : "badge-secondary"),
          }, row.isActive ? "Active" : "Inactive")])];
          (def.fields || []).forEach(function (field) {
            cells.push(h("td", { key: field.key }, fieldValue(field, row[field.key])));
          });
          cells.push(h("td", { staticClass: "text-nowrap" }, [
            h("button", {
              staticClass: "btn btn-sm btn-outline-primary mr-1",
              attrs: { type: "button" },
              on: { click: function () { self.openForm(row); } },
            }, "Edit"),
            h("button", {
              staticClass: "btn btn-sm " + (row.isActive ? "btn-outline-danger" : "btn-outline-success"),
              attrs: { type: "button" },
              on: { click: function () { self.changeStatus(row); } },
            }, row.isActive ? "Deactivate" : "Activate"),
          ]));
          return h("tr", { key: row.id }, cells);
        });
        var table = this.rulesLoading
          ? h("p", "Loading rules…")
          : this.rulesFailed
            ? h("p", { staticClass: "text-muted" }, "Rules are unavailable. Use Retry to load them again.")
            : this.rows.length
              ? h("div", { staticClass: "table-responsive" }, [
                h("table", { staticClass: "table table-striped table-bordered mb-0" }, [
                  h("thead", [h("tr", head)]),
                  h("tbody", body),
                ]),
              ])
              : h("p", { staticClass: "text-muted" }, "No rules available.");
        rules = h("div", { staticClass: "card" }, [
          h("div", { staticClass: "card-body" }, [
            this.username ? h("div", { staticClass: "mb-3" }, [
              h("span", { staticClass: "text-muted" }, "Username: "),
              h("strong", { staticClass: "mr-3" }, this.username),
              h("span", { staticClass: "text-muted" }, "Currency: "),
              h("strong", this.currencyCode),
            ]) : null,
            h("ul", { staticClass: "nav nav-tabs flex-nowrap overflow-auto mb-3" }, tabs),
            h("div", { staticClass: "d-flex flex-wrap align-items-center justify-content-between mb-3" }, [
              h("h5", { staticClass: "mb-0" }, def.label + " rules"),
              h("div", { staticClass: "d-flex align-items-center" }, [
                h("label", { staticClass: "mb-0 mr-2" }, [
                  h("input", {
                    attrs: { type: "checkbox" },
                    domProps: { checked: this.showInactive },
                    on: { change: function (event) { self.showInactive = event.target.checked; self.loadRules(); } },
                  }),
                  h("span", { staticClass: "ml-1" }, "Show inactive"),
                ]),
                h("button", {
                  staticClass: "btn btn-outline-primary",
                  attrs: { type: "button" },
                  on: { click: function () { self.loadRules(); } },
                }, this.rulesFailed ? "Retry" : "Refresh"),
              ]),
            ]),
            table,
          ]),
        ]);
      }

      var modal = null;
      if (this.editing) {
        var defEdit = this.definition();
        var inputs = (defEdit.fields || []).map(function (field) {
          var control;
          if (field.type === "boolean") {
            control = h("input", {
              attrs: { type: "checkbox", id: "wager-" + field.key },
              domProps: { checked: !!self.form[field.key] },
              on: { change: function (event) { self.form[field.key] = event.target.checked; } },
            });
          } else if (field.type === "choice" || field.lookup) {
            var options = field.values
              ? field.values.map(function (value) { return { value: value, text: String(value).replace(/_/g, " ") }; })
              : (self.lookups[field.lookup] || []);
            if (field.nullable) options = [{ value: "", text: "All" }].concat(options);
            control = h("select", {
              staticClass: "form-control" + (self.errors[field.key] ? " is-invalid" : ""),
              attrs: { id: "wager-" + field.key },
              domProps: { value: self.form[field.key] == null ? "" : self.form[field.key] },
              on: { change: function (event) { self.form[field.key] = event.target.value; } },
            }, options.map(function (option) {
              return h("option", { attrs: { value: option.value }, key: String(option.value) }, option.text);
            }));
          } else {
            control = h("input", {
              staticClass: "form-control" + (self.errors[field.key] ? " is-invalid" : ""),
              attrs: { id: "wager-" + field.key, type: field.type === "number" ? "number" : "text", min: field.type === "number" ? "0" : null, step: "any" },
              domProps: { value: self.form[field.key] == null ? "" : self.form[field.key] },
              on: { input: function (event) { self.form[field.key] = event.target.value; } },
            });
          }
          return h("div", { key: field.key, staticClass: "col-12 col-md-6 form-group" }, [
            h("label", { attrs: { for: "wager-" + field.key } }, field.label + (field.required ? " *" : "")),
            control,
            self.errors[field.key] ? h("div", { staticClass: "invalid-feedback d-block" }, self.errors[field.key]) : null,
          ]);
        });
        modal = h("div", { staticClass: "card mt-3" }, [
          h("div", { staticClass: "card-body" }, [
            h("h5", "Edit " + defEdit.label + " rule"),
            h("form", { on: { submit: function (event) { event.preventDefault(); self.save(); } } }, [
              h("div", { staticClass: "row" }, inputs),
              h("button", { staticClass: "btn btn-primary mr-2", attrs: { type: "submit", disabled: this.busy } }, "Save"),
              h("button", { staticClass: "btn btn-light", attrs: { type: "button" }, on: { click: this.closeForm } }, "Cancel"),
            ]),
          ]),
        ]);
      }

      return h("div", { staticClass: "container-fluid pt-2" }, [
        h("div", { staticClass: "page-title-box" }, [
          h("h4", { staticClass: "mb-0 font-size-18" }, "WITHDRAW WAGERING"),
        ]),
        this.notice ? h("div", { staticClass: "alert alert-success py-2" }, this.notice) : null,
        this.error ? h("div", { staticClass: "alert alert-danger py-2" }, this.error) : null,
        status,
        rules,
        modal,
      ]);
    },
  };
})();
