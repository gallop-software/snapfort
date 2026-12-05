/** Put on a page before it loads: notes every size and place the home page or a world's card is drawn at (and what it offers), from the first frame. */
export const watchMenu = () => {
  window.__menu = [];
  const look = () => {
    const panel = document.querySelector("#overlay .panel");
    if (panel && document.styleSheets.length && panel.checkVisibility({ visibilityProperty: true }) && !document.getElementById("view-menu").hidden) {
      const r = panel.getBoundingClientRect();
      const home = document.documentElement.classList.contains("home");
      const first = document.querySelector(home ? "#worlds .world" : "#world-here")?.getBoundingClientRect();
      const cards = document.querySelectorAll("#worlds .world:not(.private)").length;
      const said = [...document.querySelectorAll("#worlds .world:not(.private) small, #world-here small")].filter((s) => s.checkVisibility()).length;
      // (Where it starts and how wide, and its first card: it grows downward, as long as its worlds, and may scroll.)
      const s = `${home ? "home" : "world"} ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)} wide, card ${first ? `${Math.round(first.x)},${Math.round(first.y)} ${Math.round(first.width)}x${Math.round(first.height)}` : "none"}, ${cards} cards, ${said} described, offer ${document.getElementById("paid-offer").checkVisibility()}`;
      if (window.__menu.at(-1)?.s !== s) window.__menu.push({ s, at: Math.round(performance.now()) });
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};
