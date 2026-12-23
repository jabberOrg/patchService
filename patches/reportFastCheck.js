// patchService patch: after a report is submitted from this browser tab, the tab checks for the
// report every second until it opens the preview, instead of every 30 seconds.
//
// Why: the preview is opened by whichever tab of the user first sees that the report is ready. Kinetic means
// the submitting tab to check every 3 s for 15 s (activateHighPriorityPolling), but in UI 15.1.44 the new
// interval is queued behind the running 30 s timer, which never ends, so nothing changes (timed on a
// pilot tenant: checks stay 30 s apart after a submit).
//
// How: Kinetic's own check stream is restarted with Kinetic's own two switches, so the patch makes no request
// of its own and every check still goes through Kinetic's code (notifications, preview, printing):
//   systemMonitorInterval.next(ms)   the interval the stream reads when it starts
//   systemMonitorPolling.next(true)  "use polling": the stream is switched off and started again
// A restart is only done between two checks, never while one is running, so no preview is cut off.
//
// The fast check stops when
//   - this tab has opened a preview for every report submitted since it started,
//   - or every task started since then has finished and 5 s pass without a preview for this tab
//     (printed to a printer, failed, or opened by another tab),
//   - or 3 minutes after the last submit.
// A second submit extends the running fast check; there is never a second one.
//
// Works on its own; it does not need reportPreviewFileName.js. If the service is not as expected (push
// instead of polling, embedded client, a field missing) or anything in here throws, Kinetic's own code runs.
(function () {
  var TAG = "[reportFastCheck]";
  var FAST_MS = 1000;
  var LIMIT_MS = 180000;
  var GRACE_MS = 5000;

  // A copy injected earlier (test reruns) hands back the normal interval before this one takes over.
  var old = window.__reportFastCheck;
  if (old && typeof old.stop === "function") {
    try {
      old.stop("patch reloaded");
    }
    catch (e) {
    }
  }

  var S = window.__reportFastCheck = {
    active: false,     // a fast check is running
    svc: null,         // the notifications service of this window
    startedAt: 0,
    submits: 0,        // reports submitted since the fast check started
    previews: 0,       // previews this tab opened since then
    checks: 0,         // checks made since then
    inFlight: 0,       // checks running right now
    wantMs: 0,         // interval wanted; 0 = nothing to apply
    maxSeen: null,     // highest task number seen in any check
    startMax: null,    // highest task number known when the fast check started
    limitTimer: 0,
    graceTimer: 0,
    tracking: false,   // the check wrapper is installed
    stop: null
  };

  function isFinished(task) {
    return /^(COMPLETE|ERROR|CANCEL)/i.test(String(task && task.TaskStatus));
  }

  function taskNum(task) {
    var n = parseInt(task && task.SysTaskNum, 10);
    return isNaN(n) ? null : n;
  }

  function usable(svc) {
    var interval = svc && svc.systemMonitorInterval;
    var polling = svc && svc.systemMonitorPolling;
    return !!(
      S.tracking &&
      svc.pollingRequested === true &&
      !(svc.khpConnector && svc.khpConnector.isEmbedded) &&
      typeof svc.systemMonitorDefaultInterval === "number" &&
      svc.systemMonitorDefaultInterval > FAST_MS &&
      interval && typeof interval.next === "function" &&
      interval.observers && interval.observers.length > 0 &&
      polling && typeof polling.next === "function" && typeof polling.getValue === "function" &&
      polling.getValue() === true
    );
  }

  // Restart Kinetic's check stream with the wanted interval, but only between two checks.
  function settle() {
    if (!S.wantMs || S.inFlight > 0 || !S.svc) {
      return;
    }
    var ms = S.wantMs;
    var svc = S.svc;
    S.wantMs = 0;
    var restart = function () {
      svc.systemMonitorInterval.next(ms);
      svc.systemMonitorPolling.next(true);
    };
    try {
      if (svc.ngZone && typeof svc.ngZone.runOutsideAngular === "function") {
        svc.ngZone.runOutsideAngular(restart);
      }
      else {
        restart();
      }
    }
    catch (e) {
      console.error(TAG, "could not change the check interval:", e);
    }
  }

  function stop(reason) {
    if (!S.active) {
      return;
    }
    S.active = false;
    clearTimeout(S.limitTimer);
    clearTimeout(S.graceTimer);
    S.graceTimer = 0;
    var normal = S.svc.systemMonitorDefaultInterval;
    console.log(TAG, "fast check stopped after " + Math.round((Date.now() - S.startedAt) / 1000) + " s and " +
      S.checks + " checks: " + reason + "; back to a check every " + normal / 1000 + " s");
    S.wantMs = normal;
    settle();
  }
  S.stop = stop;

  function armLimit() {
    clearTimeout(S.limitTimer);
    S.limitTimer = setTimeout(function () {
      stop("limit of " + LIMIT_MS / 60000 + " minutes reached");
    }, LIMIT_MS);
  }

  function start(svc) {
    if (!usable(svc)) {
      return false;
    }
    if (S.active) {
      S.submits++;
      clearTimeout(S.graceTimer);
      S.graceTimer = 0;
      armLimit();
      console.log(TAG, "fast check extended: another report submitted (" + (S.submits - S.previews) +
        " waiting), limit is again " + LIMIT_MS / 60000 + " minutes");
      return true;
    }
    S.active = true;
    S.svc = svc;
    S.startedAt = Date.now();
    S.submits = 1;
    S.previews = 0;
    S.checks = 0;
    S.startMax = S.maxSeen;
    armLimit();
    console.log(TAG, "fast check started: report submitted, checking every " + FAST_MS / 1000 + " s for up to " +
      LIMIT_MS / 60000 + " minutes");
    S.wantMs = FAST_MS;
    settle();
    return true;
  }

  // The task list of one check. Decides whether every task started since the submit has finished.
  function onTasks(tasks) {
    if (!Array.isArray(tasks) || !tasks.length) {
      return;
    }
    var max = S.maxSeen;
    var oldMax = null;
    for (var i = 0; i < tasks.length; i++) {
      var n = taskNum(tasks[i]);
      if (n === null) {
        continue;
      }
      if (max === null || n > max) {
        max = n;
      }
      if (isFinished(tasks[i]) && (oldMax === null || n > oldMax)) {
        oldMax = n;
      }
    }
    S.maxSeen = max;
    if (!S.active) {
      return;
    }
    // No task list was seen before the submit: treat the finished tasks of this first list as the old ones.
    if (S.startMax === null) {
      S.startMax = oldMax === null ? -1 : oldMax;
    }
    var running = 0;
    var finished = 0;
    for (var j = 0; j < tasks.length; j++) {
      var num = taskNum(tasks[j]);
      if (num === null || num <= S.startMax) {
        continue;
      }
      if (isFinished(tasks[j])) {
        finished++;
      }
      else {
        running++;
      }
    }
    if (running === 0 && finished >= S.submits) {
      if (!S.graceTimer) {
        S.graceTimer = setTimeout(function () {
          S.graceTimer = 0;
          stop("the submitted report finished and this tab got no preview (printed, failed, or opened by another tab)");
        }, GRACE_MS);
      }
    }
    else if (S.graceTimer) {
      clearTimeout(S.graceTimer);
      S.graceTimer = 0;
    }
  }

  var sameClass = function (candidate) {
    return typeof candidate.prototype.activateHighPriorityPolling === "function" &&
      typeof candidate.prototype.getSysMonitorTasks === "function" &&
      typeof candidate.prototype.previewReport === "function";
  };

  // 1. Every check goes through here. The wrapper only counts checks that are running and reads the task
  //    list on its way back; values, errors and completion are passed on unchanged.
  S.tracking = patchService({
    patchName: "reportFastCheck.checks",
    serviceName: "KhpNotificationsService",
    methodName: "getSysMonitorTasks",
    alternateMatch: sameClass,
    override: function (original, instance, args) {
      var source = original.apply(null, args);
      try {
        if (!source || typeof source.subscribe !== "function" || typeof source.constructor !== "function") {
          return source;
        }
        var Observable = source.constructor;
        var wrapped = new Observable(function (subscriber) {
          var open = true;
          var end = function () {
            if (open) {
              open = false;
              S.inFlight--;
              // Right here the check is over and Kinetic has not started the next one yet (checks that
              // came due meanwhile wait in its queue), so this is the one safe moment for a restart.
              settle();
            }
          };
          S.inFlight++;
          if (S.active) {
            S.checks++;
          }
          var inner = source.subscribe({
            next: function (value) {
              try {
                onTasks(value);
              }
              catch (e) {
                console.error(TAG, "task list not read:", e);
              }
              subscriber.next(value);
            },
            error: function (e) {
              end();
              subscriber.error(e);
            },
            complete: function () {
              end();
              subscriber.complete();
            }
          });
          return function () {
            end();
            inner.unsubscribe();
          };
        });
        return typeof wrapped.subscribe === "function" && typeof wrapped.pipe === "function" ? wrapped : source;
      }
      catch (e) {
        console.error(TAG, "check not wrapped:", e);
        return source;
      }
    }
  });

  // 2. "A report was submitted from this tab" ends here in the top window, also for a print panel (an iframe
  //    that only submits). Kinetic's own body would queue an interval that is never used.
  patchService({
    patchName: "reportFastCheck",
    serviceName: "KhpNotificationsService",
    methodName: "activateHighPriorityPolling",
    alternateMatch: sameClass,
    fixDescription:
      "After a report is submitted, Kinetic's 3 s check for 15 s never starts (the interval is queued behind the 30 s timer). This restarts Kinetic's own check stream at 1 s until this tab opens the preview, the submitted task ends without one, or 3 minutes pass.",
    override: function (original, instance, args) {
      try {
        if (start(instance)) {
          return undefined;
        }
      }
      catch (e) {
        console.error(TAG, "falling back to the standard behavior:", e);
      }
      return original.apply(null, args);
    }
  });

  // 3. This tab is opening a preview.
  patchService({
    patchName: "reportFastCheck.preview",
    serviceName: "KhpNotificationsService",
    methodName: "previewReport",
    alternateMatch: sameClass,
    before: function () {
      if (!S.active) {
        return;
      }
      S.previews++;
      if (S.previews >= S.submits) {
        stop("this tab opened the preview");
      }
    }
  });
})();
