document.addEventListener('DOMContentLoaded', function () {
  // Footer copyright year: never hardcoded.
  var year = document.getElementById('copyright-year');
  if (year) year.textContent = new Date().getFullYear();

  var toggle = document.querySelector('.nav-toggle');
  var links = document.querySelector('.nav-links');
  if (toggle && links) {
    toggle.addEventListener('click', function () {
      var open = links.classList.toggle('open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    links.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', function () { links.classList.remove('open'); });
    });
  }
  // Photo carousel on the homepage auto-scrolls continuously via CSS animation
  // (see .carousel-track in styles.css) — no JS needed for the loop itself.
});
