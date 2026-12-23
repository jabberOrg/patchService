// The Kinetic expression that starts patchService in a page.
//
// It is not pasted anywhere by hand. tools/build-inject.js folds the code
// between the two marker lines into server/GetAppInject.cs, the method
// directive on Ice.Lib.MetaFX.GetApp, which adds it to the window onLoad
// event of every app that is in scope.
//
// What it does, in the browser:
//   1. Reads the UI version of this page (window.UXPVersion).
//   2. Looks that version up in the configuration the server put in
//      __CONFIG__ (base64 JSON, see below). No entry: nothing is loaded.
//   3. Fetches <uiVersion>/patchService.js and <uiVersion>/patchLoader.js
//      through the built-in Ice.LIB.FileTransferSvc (or, if the configuration
//      says so, the Kinetic function PatchService.GetFile) and runs
//      each only if its SHA-256 matches the pinned value. Both are fetched
//      at once; the core runs first.
//   4. Hands over to patchLoader with the pinned manifest hash, the file
//      selection for this app/layer/user, and the cache below.
//
// Browser cache: a file with a known hash is kept in the browser's Cache
// Storage ("patchService"), keyed by that hash, so a later page reads it
// without a server call. A cached copy is hashed again before it is used; one
// that does not match is fetched from the server instead. A new release has new
// hashes, so old copies are never used, and the loader drops entries no
// registered version or manifest names (cache.prune). No Cache Storage (http,
// some private windows) or localStorage "patchService.cache" = "off": every
// file comes from the server, as before. window.__patchServiceBoot.cache
// counts hits and misses.
//
// __CONFIG__ decodes to:
//   { "v": { "<uiVersion>": { "c": "<core sha256>", "l": "<loader sha256>",
//                            "m": "<manifest sha256>" } },
//     "d": true,              load the manifest's default set
//     "i": ["eventLogger.js"] extra files to load, enabled or not
//     "c": { ... },           "vars" from the PSCONFIG user code, for patches:
//                             window.__patchServiceBoot.vars
//     "f": { "d": 5,          unless PSCONFIG says "transport": "efx":
//            "r": "kineticExtension/patchService",
//            "w": 20000 } }   read files with the built-in Ice.LIB.FileTransferSvc
//                             (DownloadFile) from folder d, under r, and give up
//                             after w ms of silence. No "f": PatchService.GetFile.
//     "x": { "a": "<app id>", inline profile: the files are in the directive.
//            "m": "<menu id>" } The first file not in the browser cache is
//                             read with one GetApp call for this app and menu,
//                             additionalContext.patchServiceRelease = the UI
//                             version; the answer holds every file of the
//                             release and serves the rest of this page.
//
// It needs no dataview: it runs as the expression of a `condition` action and
// reports to the console and to window.__patchServiceBoot
// ({ uiVersion, state, error, files, cache }). A page keeps what it has loaded:
// opening a second app adds that app's files, it never unloads.
//
// Rules for the code between the markers, because Kinetic pre-processes the
// string before evaluating it and the build joins it into one line:
//   - single quotes only, no line comments, every statement ends with ";"
//   - no percent sign, no "{View.Column}" look-alikes, no tilde-underscore
//   - ES5 syntax
//#_
(function (W, t, encoded) {
  var TAG = '[patchService]';
  var boot = W.__patchServiceBoot;

  try {
    var config = JSON.parse(atob(encoded));
    var ui = W.UXPVersion || '';
    var pin = config.v[ui];

    if (boot) {
      boot.defaults = boot.defaults || config.d;
      config.i.forEach(function (name) {
        if (boot.include.indexOf(name) < 0) {
          boot.include.push(name);
        }
      });
      boot.ready = boot.ready.then(function () {
        if (!W.patchLoader) {
          return null;
        }
        return W.patchLoader.configure({ defaults: boot.defaults, include: boot.include }).load();
      })['catch'](function (e) {
        console.error(TAG, 'reload failed', e);
      });
      return true;
    }

    boot = W.__patchServiceBoot = {
      uiVersion: ui,
      state: 'starting',
      error: '',
      files: [],
      defaults: config.d,
      include: config.i.slice(),
      vars: config.c || {},
      transport: config.x ? 'inline' : config.f ? 'filetransfer' : 'efx',
      ready: Promise.resolve()
    };

    if (!pin) {
      boot.state = 'no-version';
      console.warn(TAG, 'no files registered for UI version', ui, '- registered:', Object.keys(config.v).join(', ') || 'none');
      return true;
    }

    var services = t.epSharedService.epObjectManagerSvc;
    var rest = services.getServiceByName('ErpRestService') || services.getServiceByName('EpErpRestService');

    var ft = config.f;
    var inline = config.x;
    var bundle = null;

    var fetchBundle = function () {
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          reject(new Error('no answer from PatchServiceInject after 20000 ms'));
        }, 20000);
        var request = { id: inline.a, properties: { deviceType: 'Desktop', layers: [], mode: '', applicationType: 'view', additionalContext: { inPreviewMode: false, menuId: inline.m, patchServiceRelease: ui } } };
        rest.post('Ice.LIB.MetaFXSvc', 'GetApp', { request: JSON.stringify(request) }, { suppressException: true }).subscribe(function (response) {
          clearTimeout(timer);
          var r = typeof response === 'string' ? JSON.parse(response) : response;
          var app = r && r.returnObj ? r.returnObj : r;
          var list = app ? app.Events || app.events || [] : [];
          var found = list.filter(function (item) {
            return item && item.patchServiceFiles;
          })[0];
          if (found) {
            resolve(found.patchServiceFiles);
          }
          else {
            reject(new Error('PatchServiceInject sent no files for ' + ui));
          }
        }, function (e) {
          clearTimeout(timer);
          reject(e);
        });
      });
    };

    var fetchFile = function (name) {
      if (inline) {
        bundle = bundle || fetchBundle();
        return bundle.then(function (files) {
          return Object.prototype.hasOwnProperty.call(files, name) ? { text: files[name] } : { error: name + ' is not in PatchServiceInject' };
        });
      }
      return new Promise(function (resolve, reject) {
        if (!ft) {
          rest.post('', 'GetFile', { name: name }, { efxLibrary: 'PatchService', suppressException: true }).subscribe(resolve, reject);
          return;
        }
        var timer = setTimeout(function () {
          reject(new Error(name + ': no answer from FileTransferSvc after ' + ft.w + ' ms'));
        }, ft.w);
        var done = function (settle) {
          return function (value) {
            clearTimeout(timer);
            settle(value);
          };
        };
        rest.post('Ice.LIB.FileTransferSvc', 'DownloadFile', { folder: ft.d, serverPath: ft.r + '/' + name }, { suppressException: true }).subscribe(done(function (response) {
          var r = typeof response === 'string' ? JSON.parse(response) : response;
          var base64 = r && typeof r.returnObj === 'string' ? r.returnObj : '';
          resolve(base64 ? { base64: base64 } : { error: 'not found or empty' });
        }), done(reject));
      });
    };

    var textOf = function (response) {
      var r = typeof response === 'string' ? JSON.parse(response) : response;
      var text = r.text || r.Text;
      if (text) {
        return text;
      }
      if (!(r.base64 || r.Base64)) {
        throw new Error(r.error || r.Error || 'empty response');
      }
      var binary = atob(r.base64 || r.Base64);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder('utf-8').decode(bytes);
    };

    var sha256 = function (text) {
      return W.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (digest) {
        return Array.prototype.map.call(new Uint8Array(digest), function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('');
      });
    };

    var store = null;
    try {
      if (W.caches && W.Response && !(W.localStorage && W.localStorage.getItem('patchService.cache') === 'off')) {
        store = W.caches.open('patchService');
      }
    }
    catch (e0) {
      store = null;
    }

    var cacheKey = function (hash) {
      return '/patchService-cache/' + hash;
    };

    var cacheGet = function (hash) {
      if (!store) {
        return Promise.resolve(null);
      }
      return store.then(function (c) {
        return c.match(cacheKey(hash));
      }).then(function (r) {
        return r ? r.text() : null;
      })['catch'](function () {
        return null;
      });
    };

    var cachePut = function (hash, text) {
      if (store) {
        store.then(function (c) {
          return c.put(cacheKey(hash), new W.Response(text));
        })['catch'](function () {
          return null;
        });
      }
    };

    var cache = {
      on: !!store,
      hits: 0,
      misses: 0,
      text: function (path, expected, fetchText) {
        var server = function () {
          cache.misses++;
          return fetchText(path).then(function (text) {
            return sha256(text).then(function (actual) {
              if (actual !== expected) {
                throw new Error(path + ': hash mismatch (expected ' + expected + ', got ' + actual + ')');
              }
              cachePut(expected, text);
              return text;
            });
          });
        };
        return cacheGet(expected).then(function (cached) {
          if (cached === null) {
            return server();
          }
          return sha256(cached).then(function (actual) {
            if (actual !== expected) {
              return server();
            }
            cache.hits++;
            return cached;
          });
        });
      },
      prune: function (more) {
        if (!store) {
          return Promise.resolve(0);
        }
        var keep = Object.create(null);
        var add = function (hash) {
          if (hash) {
            keep[String(hash).toLowerCase()] = true;
          }
        };
        Object.keys(config.v).forEach(function (version) {
          var p = config.v[version];
          add(p.c);
          add(p.l);
          add(p.m);
        });
        (more || []).forEach(add);
        return store.then(function (c) {
          return c.keys().then(function (requests) {
            var old = requests.filter(function (r) {
              return !keep[String(r.url || r).slice(-64)];
            });
            return Promise.all(old.map(function (r) {
              return c['delete'](r);
            })).then(function () {
              return old.length;
            });
          });
        })['catch'](function () {
          return 0;
        });
      }
    };
    boot.cache = cache;

    var fetchText = function (path) {
      return fetchFile(path).then(textOf);
    };

    var get = function (file, expected) {
      var text = cache.text(ui + '/' + file, expected, fetchText);
      text['catch'](function () {
        return null;
      });
      return text;
    };

    var evaluate = function (file, text) {
      new Function(text + '\n//# sourceURL=patchService/' + ui + '/' + file)();
    };

    var core = get('patchService.js', pin.c);
    var loader = get('patchLoader.js', pin.l);

    boot.ready = core
      .then(function (text) {
        evaluate('patchService.js', text);
        return loader;
      })
      .then(function (text) {
        evaluate('patchLoader.js', text);
        return W.patchLoader.configure({
          fetchFile: fetchFile,
          cache: cache,
          uiVersion: ui,
          manifestSha256: pin.m,
          defaults: boot.defaults,
          include: boot.include
        }).load();
      })
      .then(function (files) {
        boot.state = 'loaded';
        boot.files = files;
        console.log(TAG, 'boot ok', ui, 'core', W.patchRegistry.version, 'loader', W.patchLoader.version, 'cache', cache.on ? cache.hits + '/' + (cache.hits + cache.misses) : 'off', 'patches', W.patchRegistry.list().join(', ') || 'none');
      })['catch'](function (e) {
        boot.state = 'failed';
        boot.error = String(e && e.message ? e.message : e);
        console.error(TAG, 'boot failed', boot.error);
      });
  }
  catch (e) {
    if (boot) {
      boot.state = 'failed';
      boot.error = String(e && e.message ? e.message : e);
    }
    console.error(TAG, 'boot error', e);
  }

  return true;
})(window, typeof trans !== 'undefined' ? trans : null, '__CONFIG__')
//_#
