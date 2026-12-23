// patchService patch: a main-menu search typed while the menu is still loading shows its results
// as soon as the menu arrives, instead of staying on "No result found".
//
// Kinetic's menu panel (ep-shell-menu-panel) filters the menu items it holds when the user types. The items come
// later, from ICE.MenuSvc/GetMenuForLicenseType, through EpShellService.loadMenu(), which copies them into the
// panel but never repeats the search. This patch runs the panel's own search again right after that copy.
// It makes no server calls and uses no timers. If anything in here fails, Kinetic behaves as it does without it.
(function () {
  var TAG = "[menuSearchAfterLoad]";

  patchService({
    patchName: "menuSearchAfterLoad",
    serviceName: "EpShellService",
    methodName: "loadMenu",

    fixDescription: "A main-menu search typed before the menu finished loading stayed on \"No result found\". The search now runs again when the menu arrives.",

    after: function (instance) {
      try {
        // Not set when the menu panel has not been built yet; then nobody can have searched in it.
        var panel = instance.menuInstance;
        if (!panel || typeof panel.search !== "function" || typeof panel.isMenuTab !== "function") {
          return;
        }
        var term = panel.searchTerm;
        if (!panel.isSearching || typeof term !== "string" || !term.trim() || !panel.isMenuTab()) {
          return;
        }
        // As after a typed search, Kinetic moves the keyboard to the first result (Enter opens it). Only ask for that
        // while the user is still in the menu panel, so the focus is never taken from another screen.
        var active = document.activeElement;
        panel.needUpdateSearchItems = !!(active && active.closest && active.closest("ep-shell-menu-panel"));
        panel.search(term);
        console.log(TAG, "menu loaded, search repeated:", (panel.menuSearchData || []).length, "result(s)");
      }
      catch (e) {
        console.error(TAG, "could not repeat the search:", e);
      }
    }
  });
})();
