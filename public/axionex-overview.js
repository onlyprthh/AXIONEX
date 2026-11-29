"use strict";
// Progressive enhancement: all product information is readable without JS.
const featureButtons = [...document.querySelectorAll("[data-feature]")];
const panels = [...document.querySelectorAll("[data-panel]")];
function selectFeature(id) {
  if (!panels.some(panel => panel.dataset.panel === id)) return;
  featureButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.feature === id)));
  panels.forEach(panel => { panel.hidden = panel.dataset.panel !== id; });
}
featureButtons.forEach(button => button.addEventListener("click", () => selectFeature(button.dataset.feature)));
document.querySelectorAll("[data-open-feature]").forEach(link => link.addEventListener("click", () => selectFeature(link.dataset.openFeature)));
selectFeature("charting");
const filters = [...document.querySelectorAll("[data-filter]")];
const cards = [...document.querySelectorAll("[data-category]")];
const status = document.getElementById("filter-status");
function filterRoadmap(category) {
  filters.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.filter === category)));
  cards.forEach(card => { card.hidden = category !== "all" && card.dataset.category !== category; });
  if (status) status.textContent = cards.filter(card => !card.hidden).length + " planned items shown.";
}
filters.forEach(button => button.addEventListener("click", () => filterRoadmap(button.dataset.filter)));
const links = [...document.querySelectorAll(".nav-links a")];
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) links.forEach(link => {
      if (link.hash === "#" + entry.target.id) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    });
  }, {rootMargin:"-15% 0px -60% 0px"});
  links.forEach(link => { const section = document.getElementById(link.hash.slice(1)); if(section) observer.observe(section); });
}
