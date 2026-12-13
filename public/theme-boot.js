/* Runs before first paint (plain script in <head>, not a module). Applies the last saved theme
   (settings.theme = system | light | dark, kept by js/store.js under "ipo.theme"). */
(function(){
  var t = null;
  try { t = localStorage.getItem("ipo.theme"); } catch (e) {}
  if (t !== "light" && t !== "dark"){
    t = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  document.documentElement.setAttribute("data-theme", t);
})();
