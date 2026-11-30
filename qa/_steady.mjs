/** Put on a page before it loads: notes every size and place the menu's box is drawn at (and what it offers), from the first frame. */
export const watchMenu = () => {
  window.__menu = [];
  const look = () => {
    const panel = document.querySelector("#overlay .panel");
    if (panel && panel.checkVisibility({ visibilityProperty: true }) && document.styleSheets.length && getComputedStyle(panel).borderRadius !== "0px" && !document.getElementById("view-menu").hidden) {
      const r = panel.getBoundingClientRect(), cards = document.querySelectorAll("#worlds .world");
      const said = [...cards].filter((c) => [...c.querySelectorAll("small")].some((s) => s.checkVisibility())).length;
      const s = `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}, ${cards.length} cards, ${said} described, offer ${document.getElementById("paid-offer").checkVisibility()}`;
      if (window.__menu.at(-1)?.s !== s) window.__menu.push({ s, at: Math.round(performance.now()) });
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};
