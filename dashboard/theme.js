// Runs before first paint (loaded in <head>), so the page never flashes the wrong theme.
(function () {
  var choice = "system";
  try {
    choice = localStorage.getItem("gitea-pulse-theme") || "system";
  } catch (e) {}
  var dark = choice === "dark" || (choice === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.dataset.theme = choice;
})();
