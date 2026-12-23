// patchService patch: give every report Print Preview a meaningful tab title and PDF file name.
//
// Kinetic opens a PDF preview as an unnamed blob in an empty tab, so the tab says "about:blank" and a save
// gets a GUID as its file name. This patch replaces that one step. The new tab gets:
//   - the report row's description as its title (the server directive ReportPdfFileNameMonitor puts
//     for example "PO_<PONum>" there; reports without a line keep their description),
//   - the browser's PDF viewer with its whole toolbar (zoom, pages, rotate, print),
//   - the file name and a download button that saves "<name>.pdf".
//
// A browser names a viewer download after the URL, and a blob URL is only a GUID; nothing a page can do
// changes that. So in Chrome the patch lays its own file name and download button exactly over the
// viewer's (same place, same look). In other browsers, where the viewer's layout is not known, it shows
// a slim bar above the viewer instead. Ctrl+S inside the viewer still saves under the GUID.
//
// Only the PDF preview path is touched. If anything in here fails, Kinetic's own preview runs instead.
(function () {
  var TAG = "[reportPreviewFileName]";

  // Chrome's PDF viewer toolbar (measured on Chrome 158): 56px high, download icon centred 104px from the right.
  var CHROME_BAR = "rgb(60,60,60)";
  var DOWNLOAD_ICON =
    "<svg viewBox='0 0 24 24' width='20' height='20' fill='none' stroke='currentColor' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'>" +
    "<path d='M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 19.5h14'/></svg>";

  function isChromeViewer() {
    var ua = navigator.userAgent;
    return ua.indexOf("Chrome/") >= 0 && !/Edg|OPR|Firefox/.test(ua);
  }

  function fileNameOf(row) {
    var name = String((row && row.RptDescription) || "").replace(/\.pdf$/i, "");
    name = name.replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").replace(/^[\s.\-]+|[\s.]+$/g, "");
    if (!name) {
      name = "Report" + (row && row.RecSeq ? "_" + row.RecSeq : "");
    }
    return name.slice(0, 100) + ".pdf";
  }

  function pdfBlob(base64, fileName) {
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], fileName, { type: "application/pdf" });
  }

  function openNamedTab(base64, fileName) {
    var url = URL.createObjectURL(pdfBlob(base64, fileName));
    var tab = window.open("");
    if (!tab) {
      throw new Error("the browser blocked the preview tab");
    }

    var doc = tab.document;
    var overlay = isChromeViewer();
    doc.title = fileName;

    var style = doc.createElement("style");
    style.textContent =
      "html,body{height:100%;margin:0;overflow:hidden}" +
      "body{display:flex;flex-direction:column;position:relative;font:14px/1.2 Roboto,Segoe UI,Arial,sans-serif;background:" + CHROME_BAR + "}" +
      "iframe{flex:1;border:0;width:100%}" +
      "a{color:#f1f1f1;text-decoration:none}" +
      // Other browsers: a slim bar above the viewer.
      "#bar{display:flex;align-items:center;gap:12px;padding:6px 12px;color:#f1f1f1}" +
      "#bar #name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      "#bar a{border:1px solid #777;border-radius:4px;padding:4px 14px}" +
      "#bar a:hover{background:#555}" +
      // Chrome: the name over the viewer's GUID title, the download button over the viewer's own.
      ".over{position:absolute;top:0;height:56px;background:" + CHROME_BAR + ";color:#f1f1f1;display:flex;align-items:center}" +
      "#name.over{left:64px;right:calc(50% + 232px);min-width:0;font-weight:500}" +
      "#name.over span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      "#download.over{right:86px;width:36px;justify-content:center}" +
      "#download.over i{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:50%}" +
      "#download.over:hover i{background:rgba(255,255,255,.12)}" +
      "@media (max-width:720px){#name.over{display:none}}";
    doc.head.appendChild(style);

    var label = doc.createElement("div");
    label.id = "name";
    var labelText = doc.createElement("span");
    labelText.textContent = fileName;
    label.appendChild(labelText);

    var download = doc.createElement("a");
    download.id = "download";
    download.href = url;
    download.download = fileName;
    download.title = "Download " + fileName;

    var frame = doc.createElement("iframe");
    frame.id = "pdf";
    frame.src = url;

    if (overlay) {
      label.className = "over";
      download.className = "over";
      download.innerHTML = "<i>" + DOWNLOAD_ICON + "</i>";
      doc.body.appendChild(frame);
      doc.body.appendChild(label);
      doc.body.appendChild(download);
    }
    else {
      var bar = doc.createElement("div");
      bar.id = "bar";
      download.textContent = "Download";
      bar.appendChild(label);
      bar.appendChild(download);
      doc.body.appendChild(bar);
      doc.body.appendChild(frame);
    }

    // Ctrl+S while the focus is on this page (not inside the viewer) saves under the name too.
    doc.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === "s") {
        e.preventDefault();
        download.click();
      }
    });

    return tab;
  }

  patchService({
    patchName: "reportPreviewFileName",
    serviceName: "ErpSystemMonitorService",
    methodName: "previewReportInNewTab",
    alternateMatch: function (candidate) {
      return typeof candidate.prototype.openBytesInNewTab === "function";
    },

    fixDescription:
      "Report Print Preview opens the PDF as an unnamed blob, so the tab is about:blank and a save gets a GUID file name. This opens the same PDF in a tab titled with the report description, keeps the PDF viewer toolbar, and gives it a download button that saves <description>.pdf.",

    override: function (original, instance, args) {
      var row = args[0];
      var monitor = instance && instance.erpReportMonitor;

      if (!row || !row.SysRowID || !monitor || typeof monitor.getReportBytes !== "function") {
        return original();
      }

      var fileName = fileNameOf(row);

      // previewReport() feeds this result to an RxJS flattening operator, which accepts a Promise.
      return new Promise(function (resolve) {
        var done = false;
        var finish = function (ok) {
          if (!done) {
            done = true;
            resolve(ok);
          }
        };

        monitor.getReportBytes(row.SysRowID).subscribe({
          next: function (base64) {
            if (done) {
              return;
            }
            try {
              openNamedTab(base64, fileName);
              console.log(TAG, "opened", fileName);
              finish(true);
            }
            catch (e) {
              console.error(TAG, "falling back to the standard preview:", e);
              try {
                instance.openBytesInNewTab(base64);
                finish(true);
              }
              catch (e2) {
                finish(false);
              }
            }
          },
          error: function (e) {
            console.error(TAG, "could not get the report", e);
            finish(false);
          },
          complete: function () {
            finish(false);
          }
        });
      });
    }
  });
})();
