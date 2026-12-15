/*
 * dc-lite: a small standalone runtime for the Design Component format used by
 * this prototype. It supports {{holes}} in text and attributes, <sc-if>,
 * onClick/onKeyDown/onSubmit handlers, ref callbacks and a React-like
 * class component (state, setState, componentDidMount/DidUpdate/WillUnmount).
 */
(function () {
  "use strict";

  var HOLE = /\{\{\s*([\w.$]+)\s*\}\}/g;
  var EVENTS = { onclick: "click", onkeydown: "keydown", onsubmit: "submit", oninput: "input", onchange: "change" };

  function get(obj, path) {
    var parts = path.split("."), v = obj;
    for (var i = 0; i < parts.length; i++) {
      if (v == null) return undefined;
      v = v[parts[i]];
    }
    return v;
  }
  function interp(str, vals) {
    return str.replace(HOLE, function (_, p) {
      if (p === "true" || p === "false") return p;
      var v = get(vals, p);
      return v == null ? "" : String(v);
    });
  }

  // Convert the inert template once: handlers and refs become data attributes
  // so the browser never compiles "{{x}}" as inline JavaScript.
  function prepare(root) {
    var all = root.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      var el = all[i], attrs = Array.prototype.slice.call(el.attributes);
      for (var j = 0; j < attrs.length; j++) {
        var a = attrs[j], n = a.name.toLowerCase();
        if (n.indexOf("hint-") === 0) { el.removeAttribute(a.name); continue; }
        if (EVENTS[n]) {
          var m = /\{\{\s*([\w.$]+)\s*\}\}/.exec(a.value);
          el.removeAttribute(a.name);
          if (m) el.setAttribute("data-dcl-on-" + EVENTS[n], m[1]);
        } else if (n === "ref") {
          var r = /\{\{\s*([\w.$]+)\s*\}\}/.exec(a.value);
          el.removeAttribute(a.name);
          if (r) el.setAttribute("data-dcl-ref", r[1]);
        }
      }
    }
  }

  function DCLogic(props) {
    this.props = props || {};
    this.state = this.state || {};
  }
  DCLogic.prototype.setState = function (update, cb) {
    var rt = this.__rt;
    if (!rt) { Object.assign(this.state, typeof update === "function" ? update(this.state, this.props) : update); return; }
    rt.queue(update, cb);
  };
  DCLogic.prototype.forceUpdate = function (cb) { if (this.__rt) this.__rt.queue({}, cb); };
  window.DCLogic = DCLogic;

  function Runtime(Comp, templateHTML, mountEl) {
    var tpl = document.createElement("template");
    tpl.innerHTML = templateHTML;
    prepare(tpl.content);
    this.tpl = tpl;
    this.mountEl = mountEl;
    this.inst = new Comp({});
    this.inst.__rt = this;
    this.pending = null;
    this.cbs = [];
    this.vals = this.inst.renderVals();
    var self = this;
    this.root = this.instantiate(tpl.content.cloneNode(true));
    mountEl.appendChild(this.root.frag);
    this.root.refs.forEach(function (r) { var f = get(self.vals, r.path); if (typeof f === "function") f(r.el); });
    this.root.frag = null;
    if (this.inst.componentDidMount) this.inst.componentDidMount();
  }

  // Walk a fragment, collect bindings; sc-if blocks become comment anchors.
  Runtime.prototype.instantiate = function (frag) {
    var self = this, binds = [], refs = [], ifs = [];
    function walk(node) {
      var child = node.firstChild;
      while (child) {
        var next = child.nextSibling;
        if (child.nodeType === 1) {
          if (child.localName === "sc-if") {
            var anchor = document.createComment("sc-if");
            var block = document.createDocumentFragment();
            while (child.firstChild) block.appendChild(child.firstChild);
            child.parentNode.replaceChild(anchor, child);
            ifs.push({ anchor: anchor, key: /\{\{\s*([\w.$]+)\s*\}\}/.exec(child.getAttribute("value") || "")[1], block: block, mounted: null });
          } else {
            var attrs = Array.prototype.slice.call(child.attributes);
            for (var i = 0; i < attrs.length; i++) {
              var a = attrs[i];
              if (a.name.indexOf("data-dcl-on-") === 0) {
                (function (el, type, path) {
                  el.addEventListener(type, function (e) {
                    var f = get(self.vals, path);
                    if (typeof f === "function") f(e);
                  });
                })(child, a.name.slice(12), a.value);
              } else if (a.name === "data-dcl-ref") {
                refs.push({ el: child, path: a.value });
              } else if (a.value.indexOf("{{") !== -1) {
                binds.push({ kind: "attr", el: child, name: a.name, tpl: a.value });
              }
            }
            walk(child);
          }
        } else if (child.nodeType === 3 && child.data.indexOf("{{") !== -1) {
          binds.push({ kind: "text", node: child, tpl: child.data });
        }
        child = next;
      }
    }
    walk(frag);
    var scope = { frag: frag, binds: binds, refs: refs, ifs: ifs, nodes: Array.prototype.slice.call(frag.childNodes) };
    this.apply(scope, true);
    return scope;
  };

  Runtime.prototype.apply = function (scope) {
    var vals = this.vals, self = this;
    scope.binds.forEach(function (b) {
      var v = interp(b.tpl, vals);
      if (b.kind === "text") { if (b.node.data !== v) b.node.data = v; }
      else if (b.el.getAttribute(b.name) !== v) b.el.setAttribute(b.name, v);
    });
    scope.ifs.forEach(function (f) {
      var on = !!get(vals, f.key);
      if (on && !f.mounted) {
        var inner = self.instantiate(f.block.cloneNode(true));
        f.anchor.parentNode.insertBefore(inner.frag, f.anchor);
        inner.frag = null;
        f.mounted = inner;
        self.attachRefs(inner);
      } else if (!on && f.mounted) {
        self.detach(f.mounted);
        f.mounted = null;
      } else if (on && f.mounted) {
        self.apply(f.mounted);
      }
    });
  };

  Runtime.prototype.attachRefs = function (scope) {
    var vals = this.vals, self = this;
    scope.refs.forEach(function (r) { var f = get(vals, r.path); if (typeof f === "function") f(r.el); });
    scope.ifs.forEach(function (f) { if (f.mounted) self.attachRefs(f.mounted); });
  };

  Runtime.prototype.detach = function (scope) {
    var vals = this.vals, self = this;
    scope.ifs.forEach(function (f) { if (f.mounted) { self.detach(f.mounted); f.mounted = null; } });
    scope.refs.forEach(function (r) { var f = get(vals, r.path); if (typeof f === "function") f(null); });
    scope.nodes.forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
  };

  Runtime.prototype.queue = function (update, cb) {
    var inst = this.inst, self = this;
    if (!this.pending) {
      this.pending = { prev: Object.assign({}, inst.state) };
      Promise.resolve().then(function () { self.flush(); });
    }
    Object.assign(inst.state, typeof update === "function" ? update(inst.state, inst.props) : update);
    if (cb) this.cbs.push(cb);
  };

  Runtime.prototype.flush = function () {
    var p = this.pending; this.pending = null;
    if (!p) return;
    this.vals = this.inst.renderVals();
    this.apply(this.root);
    if (this.inst.componentDidUpdate) this.inst.componentDidUpdate(this.inst.props, p.prev);
    var cbs = this.cbs; this.cbs = [];
    cbs.forEach(function (cb) { cb(); });
  };

  window.DCLite = { mount: function (Comp, html, el) { return new Runtime(Comp, html, el); } };
})();
