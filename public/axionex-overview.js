"use strict";
// Native disclosure controls work without JavaScript; enhance by keeping one open at a time.
const sections = [...document.querySelectorAll(".details details")];
sections.forEach(section => section.addEventListener("toggle", () => {
  if (section.open) sections.forEach(other => { if (other !== section) other.open = false; });
}));
