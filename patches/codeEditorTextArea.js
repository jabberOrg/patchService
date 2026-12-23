// patchService patch: a text area (long text box, ep-text-area) that a layer has tagged becomes a
// code editor: Kinetic's own Monaco editor with line numbers, a monospace font, syntax colouring and JSON
// checking.
//
// Tagging a text area, in App Studio: add an event whose trigger is the text area itself, hook "On Create"
// (Control / onInit), with one action "property-set" (Set Property):
//   { "id": "CodeEditor_OnCreate",
//     "trigger": { "type": "Control", "target": "txtLongDesc2", "hook": "onInit" },
//     "actions": [ { "type": "property-set", "param": { "component": "txtLongDesc2",
//                    "props": [ { "prop": "codeEditor", "value": "json" } ] } } ] }
// "component" is the text area's id (its binding or guid also work). The value is the language: "json",
// "csharp", "javascript", "typescript", "sql", "xml", "html", "css", "markdown", "yaml", "plaintext", or
// "auto" (also true) to pick JSON, XML, SQL or plain text from the content. false or "off" takes the editor
// away again.
//
// Kinetic forgets a property set this way when the page is drawn again, so the patch also remembers every
// codeEditor value it sees pass through property-set, per component, until the browser page is reloaded.
// Any event that runs after the app has loaded therefore works (seen: On Create of the control, "after"
// another event, Row Changed of a data view). Seen not to work: an event of the layer on the window's
// On Load. A "codeEditor" key written straight into the component's model in the layer JSON works too, but
// App Studio's designer has no field for it.
// Untagged text areas are not touched. To get an editor on every text area of the apps in scope instead,
// set "codeEditor":"all" in the "vars" of a PSCONFIG code.
//
// Why: App Studio offers no code editor control to layouts, but the client ships Monaco for its own screens
// (Function Maintenance, the event designer) under assets/monaco. This loads it the way Kinetic does and puts
// an editor in place of each tagged text area. Which apps load this file is decided by the scope rule that
// names it; which text areas get an editor is decided by the layer.
//
// How: the text area stays in the page, hidden, and stays the control Kinetic reads and writes.
//   editor -> Kinetic   each edit is written into the text area followed by an "input" event, and leaving the
//                       editor sends "blur", so the value reaches the data view exactly as typing would
//   Kinetic -> editor   every change detection pass compares the control's value with the editor's
// Read-only, disabled and the maximum length follow the control. An edit that would go over the maximum
// length is undone, as a text area would refuse it.
//
// The bar under the editor has the language (it starts with the tag's), the length, Format, Minify (JSON) and
// a full-window toggle. A language picked by hand is remembered per field in this browser.
//
// Text areas inside a grid cell are left alone. If Monaco cannot be loaded or anything in here throws, the
// text area stays as it is.
(function () {
  var TAG = "[codeEditor]";
  var SWEEP_MS = 2000;
  var MIN_HEIGHT = 140;
  var WANTED = ["json", "csharp", "javascript", "typescript", "sql", "xml", "html", "css", "markdown", "yaml", "plaintext"];

  // A copy injected earlier (test reruns) gives the text areas back before this one takes over.
  var old = window.__codeEditorPatch;
  if (old && typeof old.dispose === "function") {
    try {
      old.dispose();
    }
    catch (e) {
    }
  }

  var S = window.__codeEditorPatch = {
    editors: [],          // one state object per text area that has an editor
    monaco: null,
    loading: null,        // promise of the Monaco load
    failed: false,        // Monaco could not be loaded: stop trying
    byInstance: new WeakMap(),
    pending: new WeakSet(),
    sweepTimer: 0,
    styleEl: null,
    disposed: false,
    all: false,           // "codeEditor":"all" in the PSCONFIG vars: every text area, tagged or not
    tagHook: false,       // the property-set watcher is installed
    tags: (old && old.tags) || {},   // component id, binding or guid -> codeEditor value seen in a property-set
    dispose: null
  };

  try {
    var boot = window.__patchServiceBoot;
    S.all = !!(boot && boot.vars && String(boot.vars.codeEditor).toLowerCase() === "all");
  }
  catch (e) {
  }

  // The tag a layer put on the control: null (none), "auto" or a language id.
  function tagOf(instance) {
    var m = instance.model;
    var v = m ? m.codeEditor : undefined;
    if ((v === undefined || v === null) && m) {
      // What a property-set action asked for, by any of the names it may have used for this control.
      var names = [m.id, instance.objectId, m.guid, m.epBinding];
      for (var i = 0; i < names.length; i++) {
        if (names[i] && Object.prototype.hasOwnProperty.call(S.tags, names[i])) {
          v = S.tags[names[i]];
          break;
        }
      }
    }
    if (v === undefined || v === null || v === false) {
      return S.all ? "auto" : null;
    }
    v = String(v).trim().toLowerCase();
    if (v === "" || v === "false" || v === "off" || v === "no" || v === "0") {
      return null;
    }
    if (v === "true" || v === "on" || v === "yes" || v === "1" || v === "all") {
      return "auto";
    }
    return v;
  }

  // Monaco sets many timers; started inside Angular's zone each of them would run a change detection pass.
  function outside(fn) {
    var Z = window.Zone;
    return Z && Z.root && typeof Z.root.run === "function" ? Z.root.run(fn) : fn();
  }

  // Same steps as Kinetic's own editor components, so whichever loads Monaco first, the other one finds it.
  function loadMonaco() {
    if (S.loading) {
      return S.loading;
    }
    S.loading = new Promise(function (resolve, reject) {
      if (typeof window.monaco === "object" && window.monaco && window.monaco.editor) {
        resolve(window.monaco);
        return;
      }
      var timer = setTimeout(function () {
        reject(new Error("Monaco did not load in 30 s"));
      }, 30000);
      var amd = function () {
        try {
          // An absolute address: Monaco's workers resolve a relative one against the site root and fail to start.
          window.require.config({ paths: { vs: new URL("assets/monaco/vs", document.baseURI).href } });
          window.require(["vs/editor/editor.main"], function () {
            clearTimeout(timer);
            if (window.monaco && window.monaco.editor) {
              resolve(window.monaco);
            }
            else {
              reject(new Error("editor.main loaded without window.monaco"));
            }
          }, function (e) {
            clearTimeout(timer);
            reject(e);
          });
        }
        catch (e) {
          clearTimeout(timer);
          reject(e);
        }
      };
      if (typeof window.require === "function" && typeof window.require.config === "function") {
        amd();
        return;
      }
      var script = document.createElement("script");
      script.type = "text/javascript";
      script.src = "assets/monaco/vs/loader.js";
      script.addEventListener("load", amd);
      script.addEventListener("error", function () {
        clearTimeout(timer);
        reject(new Error("assets/monaco/vs/loader.js not found"));
      });
      document.body.appendChild(script);
    });
    return S.loading;
  }

  function addStyle() {
    if (S.styleEl) {
      return;
    }
    var css = [
      ".ps-ce-hidden{position:absolute!important;opacity:0!important;pointer-events:none!important;width:1px!important;height:1px!important;min-height:0!important;padding:0!important;border:0!important;resize:none!important;overflow:hidden!important}",
      ".ps-ce{display:flex;flex-direction:column;box-sizing:border-box;width:100%;border:1px solid rgba(128,128,128,.45);border-radius:3px;background:#fffffe;resize:vertical;overflow:hidden;min-height:" + MIN_HEIGHT + "px;order:3;flex:1 1 100%}",
      ".ps-ce-container{flex-wrap:wrap!important}",
      ".ps-ce.ps-ce-dark{background:#1e1e1e;color:#ddd}",
      ".ps-ce.ps-ce-max{position:fixed;left:5vw;top:4vh;width:90vw!important;height:92vh!important;z-index:20000;margin:0;resize:none;box-shadow:0 0 0 100vmax rgba(0,0,0,.45)}",
      ".ps-ce-body{flex:1 1 auto;min-height:0;position:relative}",
      ".ps-ce-bar{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:2px 8px;font:12px/20px Segoe UI,Arial,sans-serif;border-top:1px solid rgba(128,128,128,.35);background:rgba(128,128,128,.12);user-select:none}",
      ".ps-ce-bar select,.ps-ce-bar button{font:inherit;color:inherit;background:transparent;border:1px solid rgba(128,128,128,.5);border-radius:3px;padding:0 6px;height:20px;cursor:pointer}",
      ".ps-ce-dark .ps-ce-bar select option{color:#000}",
      ".ps-ce-bar button:disabled{opacity:.4;cursor:default}",
      ".ps-ce-len{margin-left:auto}",
      ".ps-ce-len.ps-ce-over{color:#d32f2f;font-weight:600}",
      ".ps-ce-ro{opacity:.7}"
    ].join("\n");
    S.styleEl = document.createElement("style");
    S.styleEl.setAttribute("data-ps", "codeEditor");
    S.styleEl.textContent = css;
    document.head.appendChild(S.styleEl);
  }

  function detect(text) {
    var t = String(text || "").replace(/^\s+/, "");
    if (/^[{[]/.test(t)) {
      return "json";
    }
    if (/^<[?!a-zA-Z]/.test(t)) {
      return "xml";
    }
    if (/^(select|with|insert|update|delete|create|alter|declare)\s/i.test(t)) {
      return "sql";
    }
    return "plaintext";
  }

  function isDark(el) {
    var node = el;
    while (node && node.nodeType === 1) {
      var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(getComputedStyle(node).backgroundColor || "");
      if (m && (m[4] === undefined || parseFloat(m[4]) > 0.5)) {
        return (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) < 110;
      }
      node = node.parentElement;
    }
    return false;
  }

  // Read when first needed: nothing in this file touches the browser while it loads.
  var nativeValue = null;

  function modelValue(instance) {
    var v = instance.value;
    return v === null || v === undefined ? "" : String(v);
  }

  function langKey(st) {
    return "psCodeEditor.lang." + (st.host.getAttribute("ep-object-id") || "") + "|" + (st.host.getAttribute("ep-binding") || "");
  }

  function setLanguage(st, lang) {
    var use = lang === "auto" ? detect(st.editor.getValue()) : lang;
    if (st.model.getLanguageId && st.model.getLanguageId() === use) {
      return;
    }
    S.monaco.editor.setModelLanguage(st.model, use);
  }

  function refreshBar(st) {
    var len = st.editor.getValue().length;
    var max = st.max > 0 ? st.max : 0;
    st.lenEl.textContent = max ? len + " / " + max : String(len);
    st.lenEl.classList.toggle("ps-ce-over", !!max && len > max);
    var lang = st.model.getLanguageId ? st.model.getLanguageId() : "";
    st.minBtn.disabled = st.readOnly || lang !== "json";
    st.fmtBtn.disabled = st.readOnly;
    st.roEl.textContent = st.readOnly ? "read-only" : "";
    if (st.langSel.value === "auto") {
      st.langSel.options[0].textContent = "Auto (" + lang + ")";
    }
    else {
      st.langSel.options[0].textContent = "Auto";
    }
  }

  // Editor -> text area, as if typed.
  function push(st) {
    var v = st.editor.getValue();
    if (st.ta.value === v) {
      return;
    }
    if (!nativeValue) {
      nativeValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
    }
    nativeValue.set.call(st.ta, v);
    st.ta.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function setEditorValue(st, v) {
    st.setting = true;
    try {
      outside(function () {
        st.editor.setValue(v);
      });
      st.lastLen = v.length;
      if (st.langSel.value === "auto") {
        setLanguage(st, "auto");
      }
    }
    finally {
      st.setting = false;
    }
    refreshBar(st);
  }

  // Called on every change detection pass of the control: keep it cheap.
  function sync(st, instance) {
    var ro = !!(instance.disabled || instance.readonly);
    if (ro !== st.readOnly) {
      st.readOnly = ro;
      st.editor.updateOptions({ readOnly: ro });
      st.wrap.classList.toggle("ps-ce-ro", ro);
      refreshBar(st);
    }
    var max = parseInt(instance.maxLength, 10);
    max = isNaN(max) ? 0 : max;
    if (max !== st.max) {
      st.max = max;
      refreshBar(st);
    }
    if (st.dirty) {
      return;
    }
    var v = modelValue(instance);
    if (v !== st.seen) {
      st.seen = v;
      if (v !== st.editor.getValue()) {
        setEditorValue(st, v);
      }
    }
  }

  function minify(st) {
    try {
      var out = JSON.stringify(JSON.parse(st.editor.getValue()));
      replaceAll(st, out);
    }
    catch (e) {
      console.warn(TAG, "not minified, the text is not valid JSON:", e.message);
    }
  }

  // One undoable edit, so Ctrl+Z brings the text back.
  function replaceAll(st, text) {
    if (st.readOnly || text === st.editor.getValue()) {
      return;
    }
    st.editor.pushUndoStop();
    st.editor.executeEdits(TAG, [{ range: st.model.getFullModelRange(), text: text }]);
    st.editor.pushUndoStop();
  }

  function format(st) {
    var lang = st.model.getLanguageId ? st.model.getLanguageId() : "";
    if (lang === "json") {
      try {
        replaceAll(st, JSON.stringify(JSON.parse(st.editor.getValue()), null, 2));
        return;
      }
      catch (e) {
      }
    }
    var action = st.editor.getAction && st.editor.getAction("editor.action.formatDocument");
    if (action && typeof action.run === "function") {
      action.run();
    }
  }

  function button(text, title, onClick) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.title = title;
    b.tabIndex = -1;
    b.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      onClick();
    });
    return b;
  }

  function attach(instance) {
    var monaco = S.monaco;
    var host = instance.elementRef && instance.elementRef.nativeElement;
    var ta = host && host.querySelector("textarea");
    if (!ta || !ta.isConnected || ta.classList.contains("ps-ce-hidden")) {
      return false;
    }
    if ((instance.model && instance.model.isEmbeddedOnGrid) || ta.closest("td,[role=gridcell],.k-grid")) {
      S.byInstance.set(instance, { skipped: true });
      return true;
    }
    addStyle();

    var st = {
      instance: instance, host: host, ta: ta,
      wrap: document.createElement("div"), body: document.createElement("div"), bar: document.createElement("div"),
      editor: null, model: null,
      dirty: false,       // typed since the last hand-over to Kinetic
      setting: false,     // the patch itself is changing the editor
      selfFocus: false,   // the patch itself is sending focus to the text area
      seen: null,         // control value at the last pass
      lastLen: 0,
      readOnly: !!(instance.disabled || instance.readonly),
      max: 0,
      subs: [], onTaFocus: null, tag: "auto"
    };
    var maxLen = parseInt(instance.maxLength, 10);
    st.max = isNaN(maxLen) ? 0 : maxLen;

    var height = Math.max(ta.offsetHeight || 0, MIN_HEIGHT);
    var dark = isDark(ta);
    st.wrap.className = "ps-ce" + (dark ? " ps-ce-dark" : "") + (st.readOnly ? " ps-ce-ro" : "");
    st.wrap.style.height = (height + 24) + "px";
    st.body.className = "ps-ce-body";
    st.bar.className = "ps-ce-bar";
    st.wrap.appendChild(st.body);
    st.wrap.appendChild(st.bar);

    // Bar: language, read-only note, Format, Minify, full window, length.
    st.langSel = document.createElement("select");
    st.langSel.title = "Language";
    st.langSel.tabIndex = -1;
    var known = {};
    monaco.languages.getLanguages().forEach(function (l) {
      known[l.id] = true;
    });
    ["auto"].concat(WANTED.filter(function (id) {
      return known[id];
    })).forEach(function (id) {
      var o = document.createElement("option");
      o.value = id;
      o.textContent = id === "auto" ? "Auto" : id;
      st.langSel.appendChild(o);
    });
    var saved = null;
    try {
      saved = localStorage.getItem(langKey(st));
    }
    catch (e) {
    }
    st.tag = tagOf(instance) || "auto";
    if (saved && known[saved]) {
      st.langSel.value = saved;
    }
    else if (st.tag !== "auto" && known[st.tag]) {
      // The tag names a language that is not in the short list: add it.
      if (WANTED.indexOf(st.tag) < 0) {
        var extra = document.createElement("option");
        extra.value = st.tag;
        extra.textContent = st.tag;
        st.langSel.appendChild(extra);
      }
      st.langSel.value = st.tag;
    }
    else if (st.tag !== "auto") {
      console.warn(TAG, "codeEditor tag \"" + st.tag + "\" is not a language Monaco knows; using Auto");
    }
    st.roEl = document.createElement("span");
    st.lenEl = document.createElement("span");
    st.lenEl.className = "ps-ce-len";
    st.lenEl.title = "Characters / maximum";
    st.fmtBtn = button("Format", "Format the text (JSON: indent)", function () {
      format(st);
    });
    st.minBtn = button("Minify", "JSON on one line, without spaces", function () {
      minify(st);
    });
    st.maxBtn = button("⤢", "Full window on/off (Esc leaves)", function () {
      st.wrap.classList.toggle("ps-ce-max");
      st.editor.layout();
      st.editor.focus();
    });
    [st.langSel, st.fmtBtn, st.minBtn, st.maxBtn, st.roEl, st.lenEl].forEach(function (el) {
      st.bar.appendChild(el);
    });

    ta.parentNode.insertBefore(st.wrap, ta.nextSibling);
    ta.parentNode.classList.add("ps-ce-container");
    ta.classList.add("ps-ce-hidden");

    var value = modelValue(instance);
    if (ta.value && ta.value !== value) {
      // Typed and not handed over yet (the control commits on blur): keep what the user sees.
      value = ta.value;
      st.dirty = true;
    }
    st.seen = modelValue(instance);
    st.lastLen = value.length;
    var lang = st.langSel.value === "auto" ? detect(value) : st.langSel.value;

    outside(function () {
      st.model = monaco.editor.createModel(value, lang);
      st.editor = monaco.editor.create(st.body, {
        model: st.model,
        theme: dark ? "vs-dark" : "vs",
        readOnly: st.readOnly,
        automaticLayout: true,
        minimap: { enabled: false },
        wordWrap: "on",
        scrollBeyondLastLine: false,
        fixedOverflowWidgets: true,
        fontSize: 13,
        tabSize: 2,
        lineNumbersMinChars: 3,
        renderLineHighlight: "line",
        scrollbar: { alwaysConsumeMouseWheel: false }
      });

      st.subs.push(st.editor.onDidChangeModelContent(function () {
        if (st.setting) {
          return;
        }
        var len = st.editor.getValue().length;
        if (st.max > 0 && len > st.max && len > st.lastLen) {
          // Over the control's maximum length: take the edit back, as a text area would not accept it.
          st.setting = true;
          try {
            st.editor.trigger(TAG, "undo", null);
          }
          finally {
            st.setting = false;
          }
          st.lenEl.classList.add("ps-ce-over");
          setTimeout(function () {
            refreshBar(st);
          }, 600);
          if (st.editor.getValue().length > st.max && st.editor.getValue().length > st.lastLen) {
            return;
          }
          len = st.editor.getValue().length;
        }
        st.lastLen = len;
        st.dirty = true;
        if (st.langSel.value === "auto") {
          setLanguage(st, "auto");
        }
        refreshBar(st);
        try {
          push(st);
        }
        catch (e) {
          console.error(TAG, "edit not written to the text area:", e);
        }
      }));

      st.subs.push(st.editor.onDidFocusEditorWidget(function () {
        st.selfFocus = true;
        try {
          st.ta.dispatchEvent(new FocusEvent("focus"));
        }
        catch (e) {
        }
        st.selfFocus = false;
      }));

      st.subs.push(st.editor.onDidBlurEditorWidget(function () {
        try {
          push(st);
          st.ta.dispatchEvent(new FocusEvent("blur"));
        }
        catch (e) {
          console.error(TAG, "value not handed over on blur:", e);
        }
        // From here on the control's value wins again.
        st.dirty = false;
        st.seen = null;
      }));

      // Esc leaves the full window, and only then.
      st.editor.addCommand(monaco.KeyCode.Escape, function () {
        st.wrap.classList.remove("ps-ce-max");
        st.editor.layout();
      }, "!suggestWidgetVisible && !findWidgetVisible && !parameterHintsVisible && !renameInputVisible");
    });

    st.langSel.addEventListener("change", function () {
      var v = st.langSel.value;
      try {
        if (v === "auto") {
          localStorage.removeItem(langKey(st));
        }
        else {
          localStorage.setItem(langKey(st), v);
        }
      }
      catch (e) {
      }
      setLanguage(st, v);
      refreshBar(st);
    });

    // Kinetic (or a label click) focuses the text area: pass it on to the editor.
    st.onTaFocus = function () {
      if (!st.selfFocus && st.editor) {
        st.editor.focus();
      }
    };
    ta.addEventListener("focus", st.onTaFocus);

    S.byInstance.set(instance, st);
    S.editors.push(st);
    if (!S.sweepTimer) {
      // Started with the first editor: a page without a tagged text area runs no timer.
      outside(function () {
        S.sweepTimer = setInterval(sweep, SWEEP_MS);
      });
    }
    refreshBar(st);
    console.log(TAG, "editor on " + (host.getAttribute("ep-object-id") || ta.id || "text area") +
      " (" + (host.getAttribute("ep-binding") || "no binding") + "), tag " + st.tag + ", language " + lang +
      (st.max ? ", max " + st.max : "") + (st.readOnly ? ", read-only" : ""));
    return true;
  }

  function detach(st) {
    var i = S.editors.indexOf(st);
    if (i >= 0) {
      S.editors.splice(i, 1);
    }
    S.byInstance.delete(st.instance);
    try {
      st.subs.forEach(function (d) {
        d.dispose();
      });
      if (st.editor) {
        st.editor.dispose();
      }
      if (st.model) {
        st.model.dispose();
      }
    }
    catch (e) {
    }
    if (st.onTaFocus) {
      st.ta.removeEventListener("focus", st.onTaFocus);
    }
    st.ta.classList.remove("ps-ce-hidden");
    if (st.ta.parentNode) {
      st.ta.parentNode.classList.remove("ps-ce-container");
    }
    if (st.wrap.parentNode) {
      st.wrap.parentNode.removeChild(st.wrap);
    }
  }

  // Controls that left the page (another page, a closed panel) give their editor back.
  function sweep() {
    for (var i = S.editors.length - 1; i >= 0; i--) {
      var st = S.editors[i];
      if (!st.ta.isConnected || !st.wrap.isConnected) {
        detach(st);
      }
    }
  }

  function want(instance) {
    if (S.disposed || S.failed || S.pending.has(instance)) {
      return;
    }
    S.pending.add(instance);
    outside(function () {
      loadMonaco().then(function (monaco) {
        S.monaco = monaco;
        // Not inside the change detection pass that reported the control.
        setTimeout(function () {
          S.pending.delete(instance);
          if (S.disposed || S.byInstance.has(instance) || !tagOf(instance)) {
            return;
          }
          try {
            attach(instance);
          }
          catch (e) {
            console.error(TAG, "no editor for this text area, it stays as it is:", e);
            S.byInstance.set(instance, { skipped: true });
          }
        }, 0);
      }, function (e) {
        S.failed = true;
        console.error(TAG, "Monaco could not be loaded, text areas stay as they are:", e);
      });
    });
  }

  S.dispose = function () {
    S.disposed = true;
    clearInterval(S.sweepTimer);
    S.editors.slice().forEach(detach);
    if (S.styleEl && S.styleEl.parentNode) {
      S.styleEl.parentNode.removeChild(S.styleEl);
    }
  };

  // classStyle() is read by the text area's template on every change detection pass, so it reports every
  // live text area, including those that were on the page before this file loaded.
  var installed = patchService({
    patchName: "codeEditorTextArea",
    serviceName: "EpTextArea",
    methodName: "classStyle",
    alternateMatch: function (candidate) {
      return typeof candidate.prototype.epTextAreaBlur === "function" &&
        typeof candidate.prototype.epTextAreaCustomActionClick === "function";
    },
    fixDescription:
      "Layouts have no code editor control. A text area whose model a layer tags with codeEditor (a language, or auto) gets Kinetic's own Monaco editor in its place (line numbers, monospace, syntax colouring, JSON checking); the text area stays the bound control.",
    before: function (instance) {
      if (!S.tagHook) {
        watchTags();
      }
      var st = S.byInstance.get(instance);
      var tag = tagOf(instance);
      if (!st) {
        if (tag) {
          want(instance);
        }
        return;
      }
      if (st.skipped) {
        return;
      }
      if (!tag) {
        // The tag was taken away: the text area comes back.
        detach(st);
        return;
      }
      if (tag !== st.tag) {
        // Another language was tagged: start again with it.
        detach(st);
        want(instance);
        return;
      }
      if (!st.ta.isConnected) {
        // The template drew a new text area for the same control.
        detach(st);
        want(instance);
        return;
      }
      sync(st, instance);
    }
  });

  if (!installed) {
    console.error(TAG, "text area class not found, nothing changed");
  }

  // Every property-set action goes through setProperty of Kinetic's component service. Only read: codeEditor
  // values are remembered per component. The service's class is not a webpack export, so the hook goes on
  // the prototype of the live service, as soon as the app has made it.
  function watchTags() {
    if (S.tagHook || S.disposed) {
      return;
    }
    var svc = null;
    try {
      svc = getService("MetaFxComponentService");
    }
    catch (e) {
    }
    var proto = svc && Object.getPrototypeOf(svc);
    if (!proto || typeof proto.setProperty !== "function") {
      return;
    }
    S.tagHook = installMethodPatch(proto, "setProperty", {
      patchName: "codeEditorTextArea.tags",
      serviceName: "MetaFxComponentService",
      before: function (instance, args) {
        var o = args[0];
        if (!o || !o.component || !Array.isArray(o.props)) {
          return;
        }
        for (var i = 0; i < o.props.length; i++) {
          var p = o.props[i];
          if (p && p.prop === "codeEditor") {
            if (S.tags[o.component] !== p.value) {
              console.log(TAG, "tag from property-set: " + o.component + " = " + p.value);
            }
            S.tags[o.component] = p.value;
          }
        }
      }
    });
  }

  S.watchTags = watchTags;
  watchTags();
})();
