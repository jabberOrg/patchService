# patchService

patchService fixes and extends the Kinetic (Epicor) browser client without changing Kinetic itself. A patch is a small JavaScript file that wraps one method of one Kinetic class. One method directive adds a short bootstrap to the apps you choose, and the browser then loads the patches for that app and user, running a file only if its SHA-256 hash matches the one built into the directive.

This repository is the **minimal (inline) form**: the directive carries the files itself, so a tenant needs nothing else installed. There are no files to upload, no functions and no settings to create.

- **One import installs it, and disabling one directive turns it off.**
- **Nothing is installed on a workstation.** Patches reach every browser through Kinetic's own app loading.
- **Each Kinetic UI version gets its own build,** so after an upgrade nothing loads until you have retested and built for the new version.
- **Browsers keep the files.** After the first page they are read from the browser's Cache Storage, checked against their hashes again, and no server call is made for them.

Not affiliated with or endorsed by Epicor. Kinetic is a trademark of Epicor Software Corporation.

## How a page gets its patches

1. A user opens an app. Kinetic calls `Ice.Lib.MetaFX.GetApp`.
2. The method directive `PatchServiceInject` checks its scope rule against the app, the layers it was opened with, and the user and their security groups. If the rule applies, it puts the bootstrap in front of the app's window `onLoad` actions, with the hashes of the files built for each UI version.
3. In the browser, the bootstrap reads the page's UI version (`window.UXPVersion`). It reads the core (`patchService.js`), the loader (`patchLoader.js`) and the manifest from the browser cache. If any is missing, it makes one more `GetApp` call for the same app and menu, and the directive answers with every file of that UI version.
4. Every file is checked against its hash before it runs. The loader then runs the patches the rule selects.

Look for `[patchService] boot ok <uiVersion> core <n> loader <n> cache <hits>/<files> patches ...` in the browser console, or at `window.__patchServiceBoot` and `patchLoader.status()`.

## Install

You need Node.js 18 or later to build, and a Kinetic login that may import method directives.

1. **Find your UI version.** Open any app, press F12, and run `UXPVersion` in the console, for example `2025.1.10`.
2. **Build the directive:**

   ```
   node tools/build-inline.js --ui <uiVersion>
   ```

   This writes `dist/inline/PatchServiceInject.bpm`. By default every app and every user gets the manifest's default set (see [Patches](#patches)). Choose otherwise with `--scope`:

   ```
   node tools/build-inline.js --ui <uiVersion> --scope '{"app":["Erp.UI.PO*"],"patches":["reportFastCheck.js"]}'
   ```

3. **Import it:** Method Directives Maintenance > Actions > Import, choose the `.bpm` file. The directive `PatchServiceInject` appears as a post-processing directive on `Ice.Lib.MetaFX.GetApp`, enabled.
4. **See it work:** open an app from the menu with the console open (F12). You should see the `boot ok` line. Reload the page: the `cache` count now equals the number of files, and no further `GetApp` call is made for them.

Try it in a pilot or test environment first.

## Scope rules

The rule built into the directive (`--scope`) applies as long as the tenant has no active user code of the user code type `PSSCOPE`. To change who gets what without rebuilding, create that user code type in User Defined Codes Maintenance and add one user code per rule, with the rule as JSON in its Long Description (at most 300 characters). As soon as one is active, only those rules count.

| Key | Meaning |
| --- | --- |
| `app` | Required. App ids. `"Erp.UI.PO*"` is a prefix, `"*"` is every app |
| `layer` | Optional. Only when the app is opened with one of these layers |
| `group` | Optional. Only for members of one of these security groups |
| `user` | Optional. Only for these user ids. With `group` and `user` both, the rule applies to the members of the groups and to the named users |
| `patches` | Optional. File names to load. Without it, the manifest's default set loads |
| `preview` | Optional. `true` also loads in Application Studio Preview. Testing only |

Every rule that applies to an app contributes its files. Within one browser tab, files only add up: opening a second app adds what its rules select and unloads nothing, and a patch acts on the whole tab. The schema is [schema/psscope.schema.json](schema/psscope.schema.json).

Whoever can change User Defined Codes can then change what loads. Keep that maintenance with the people who may import directives.

## Patches

The files are in [patches/](patches/) and listed in [patches/manifest.json](patches/manifest.json). "Default" patches load under any rule that names no `patches`.

| File | Loads | What it does |
| --- | --- | --- |
| `reportPreviewFileName.js` | Default | Report Print Preview opens in a tab titled after the report, with a download button that saves `<title>.pdf` instead of a GUID file name. Optional directive [server/deps/ReportPdfFileNameMonitor.cs](server/deps/ReportPdfFileNameMonitor.cs) puts a document name such as `PO_1234` in the title |
| `reportFastCheck.js` | Default | After a report is submitted, the tab checks for it every second instead of every 30, so the preview opens sooner |
| `menuSearchAfterLoad.js` | Default | Repeats a main-menu search that was typed before the menu had loaded. Only helps when an app page has started the loader; the Home page loads no app, so it gets no patches |
| `lateLocaleEventReplayPatch.js` | When named | Fixes the Application Studio New button wizard not showing the application selector |
| `codeEditorTextArea.js` | When named | A text area that a layer tags with `codeEditor` becomes Kinetic's Monaco code editor (JSON, C#, SQL and others). The file's header shows the layer event |
| `eventLogger.js` | When named | Development: logs every `EpEventService` broadcast to the console |
| `patchHelperPatch.js` | When named | Development: console helpers (`window.patchHelper`) for finding what to patch |

A patch changes Kinetic's own browser code. Retest each one on every UI version before you build for it.

### Writing a patch

```js
patchService({
  patchName: "myFix",
  serviceName: "EpEventService",    // a Kinetic class, found in the page's webpack modules
  methodName: "broadcast",
  before(instance, args) { /* ... */ },
  after(instance, args, result) { /* ... */ }
});
```

`patchService()` returns `true` when installed, `false` when the class is not found, and `"pending"` while it waits for a running instance. Then add the file to `patches/manifest.json`, run `node tools/update-manifest.js` to fill in its hash, and build again.

## Updating and removing

- **New patches or a new UI version:** build again and import. **An import never replaces a directive:** it adds a second `PatchServiceInject` beside the old one, and both run. After the import, delete the older one in Method Directives Maintenance. Browsers fetch the changed files once and keep using the cached copies of the others.
- **Kinetic upgrade:** the UI version changes, and pages load nothing until you build for the new version. Retest your patches, then build with `--ui <new version>`. Give `--ui` twice to cover both versions during the change.
- **Turn it off:** disable the directive. **Remove it:** delete the directive. Copies left in browser caches never run without the directive.
- **One browser without the cache:** in its console, `localStorage.setItem("patchService.cache", "off")`.

## Files

| Path | What it is |
| --- | --- |
| `patchService.js` | The core: finds Kinetic classes and running instances, and wraps their methods |
| `patchLoader.js` | Loads the files a page needs, checks their hashes, and tracks what each one installed |
| `bootstrap.js` | The expression the directive adds to an app. Its rules are at the top of the file |
| `patches/` | The patches and their manifest |
| `server/GetAppInject.template.cs` | The directive's code; `tools/build-inline.js` fills in the bootstrap, the files and the scope rule |
| `server/bpm/PatchServiceInject.dataset.xml` | The directive's settings, as Kinetic exports them, without code |
| `tools/build-inline.js` | Builds the importable directive |
| `tools/update-manifest.js` | Fills in the manifest's hashes |
| `tools/tests/` | `node tools/tests/inline-test.js` and `node tools/tests/sim-test.js`, no server needed |

The directive's code also reads settings from two other user code types (`PSVER`, `PSCONFIG`) and can read files from Kinetic instead of carrying them. That is a larger form of patchService, and its tools are not in this repository. A directive built here ignores `PSVER` user codes.

## Licence

MIT, see [LICENSE](LICENSE).
