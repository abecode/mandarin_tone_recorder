"use strict";

/*
 * Applies the two preferences that change how the page looks before it is
 * first painted, so a saved dark theme never flashes light. Loaded without
 * `defer` in <head> for that reason; everything else lives in ui.js.
 */
(function () {
  var root = document.documentElement;
  var read = function (key) {
    try {
      return localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  };
  var theme = read("mtr.theme");
  if (theme === "light" || theme === "dark") root.dataset.theme = theme;
  if (read("mtr.hanziStyle") === "sans") root.dataset.hanzi = "sans";
})();
