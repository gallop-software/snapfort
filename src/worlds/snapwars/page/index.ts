import type { WorldPage } from "../../pageDoors";
import { startCommand } from "./command";
import { ICONS } from "./icons";
import { outfit } from "./outfit";
import { scenery } from "./scenery";
import { siegeModel } from "./siege";
import { sounds } from "./sounds";
import { pieceSkin } from "./textures";

/** Everything SnapWars draws and plays. */
export const page: WorldPage = {
  scenery,
  pieceSkin,
  outfit,
  siegeModel,
  sounds,
  // Pale lakebed dust.
  dust: [0.9, 0.86, 0.76],
  // A general starts with nothing picked: pieces cost lithium here, and the first clicks are on the army.
  emptyHanded: true,
  // No siege engine here (armies do the breaking) and one material: in the engine's place on the row is Command,
  // which opens the general's own menu in the same boxes.
  // Walls, floors and ramps (a platform to command from); no canopies. A wall is all that shelters from fire here.
  row: { siege: false, material: "brick", pieces: ["wall", "floor", "ramp"] },
  tools: [
    { id: "build", label: "Build", key: "B", icon: ICONS.build!, press: true },
    { id: "select", label: "Army", key: "R", icon: ICONS.army!, press: true },
    { id: "works", label: "Make", key: "Q", icon: ICONS.foundry!, press: true },
  ],
  // (And is told how a general plays by SnapWars's own first notes, not to try placing walls.)
  ownTips: true,
  controls: {
    cards: [
      ["left", "Pick", "Click a unit or building"],
      ["right", "Send", "Right click: go, or attack"],
      ["left", "Pick many", "Hold on the ground, sweep"],
      ["R", "Army", "Again: one kind"],
      ["Q", "Make", "Again: the next kind"],
      ["B", "Build", "Pick one, click a spot"],
      ["F", "Attack", "Then click where"],
      ["Tab", "Map", "Right click to send"],
            ["⌫", "Back", "Or let go"],
    ],
    keys: [
      ["Click a unit", "Select (twice: all of that kind near it; hold and sweep: all you pass)"],
      ["Hold on the ground", "Look away and let go: every unit of yours in the ring is selected (Shift adds)"],
      ["Right click", "Send the selected: move, attack, rally (with an order in hand, that order there)"],
      ["F / X", "Attack, then click (fights all it meets on the way, until there) · Stop"],
      ["C / V", "Hold position · Patrol (H and P too)"],
      ["E", "EMP, or Unload"],
      ["M", "Move, then click (a right click does it at once)"],
      ["1–8", "Choosing a colour: 1 to 7, if it is open; 8 is a bystander (with nothing else open they recall groups)"],
      ["B", "Build menu, whatever is selected (V for the advanced buildings)"],
      ["Walls · floors", "Shields, whoever built them: shots never pass one. Fire over a wall from a floor above it; a turret aimed onto a floor goes up on it, and reaches 1.3 times as far"],
      ["J", "Change army, or be a bystander (also in the Esc menu)"],
      ["Q", "Every Foundry; again, every Skyport, Titan bay, Core, Armory. A unit's key makes one (Shift: five), at whichever is done soonest; X takes off the last ordered"],
      ["Shift + 1–9", "Save a group, standing still (Alt or Ctrl work too)"],
      ["1–9", "Recall a group (twice: face it)"],
      ["R", "The whole army (` too). Again, one kind after another; or a kind's key (T Troopers, O Scouts, K Tanks, Y artillery, N Missile trucks, G gunships, U transports, L EMP drones, I Titans), Shift to add it"],
      ["Shift", "Add to the selection · queue orders (standing still: walking, it is running)"],
      ["Tab", "The map: right click sends the selected there"],
      ["Backspace", "Up one level: placing → its buildings → (advanced → basic) → what is selected → nothing"],
    ],
    touch: ["Tap your army, then tap where to go · Tap a building to use it · Tap the map to look around"],
    note: "SnapWars has seven colours for people, and one computer army (pink) that plays whenever someone is here. Everyone is on one side, against pink: you see what the other colours see, nobody shoots their own side, and nobody can be told to. Destroy pink's last Command Core and the war is won: pink is gone, and a minute later a new war begins for everyone, each army afresh. (In a New SnapWars room there is no computer: its colours fight each other, alone or in teams.) Pink is hard, but fair (it has what you have, and sees what you would). It booms first: new bases fast, each with turrets up on towers and a ring of walls with four gates, then Titans, Tanks and drones. Once it has three guarded bases it comes for you: its waves gather out of reach until they outnumber what they have seen of you, then come in together. Hit it early, before it is booming. You choose a colour that is open, and it is yours alone: it begins a new army of your own, on open ground, behind an invisible shield round your Core for its first five minutes (and again after being routed): nothing of an enemy's gets in, no shot crosses it either way, and it shows itself where it is hit or run into. Press J at any moment to change to another colour that is open, or to be a bystander: bystanders wear grey, walk about and talk, and build and command nothing. An army you leave is kept for you for a minute (only the last one), then disappears, everything of it, and its colour is open: come back later and you begin again. Haulers mine lithium by themselves, always, for the nearest Command Core (and the next nearest when it falls): they are never selected or ordered, and never idle. Build an army, and command it: units do only what they are told. They shoot whatever of the enemy's comes within range (walls too), on the move as well, and never go after anything; a plain move never stops, so you can always pull them out; a patrol stops to destroy what it meets; told to attack (a thing, or a spot on the ground), they stop as far off as they can shoot from to destroy whatever they meet, the target first, then go on, and end standing where it was; a group marches at the pace of its slowest. Buildings stand the moment they are paid for; units take a little time, shown over the row. With nothing selected the keys build, as everywhere; with units selected they are orders; with a building selected they are what it makes. The row shows which. Walls, floors and ramps are the pieces: build a platform anywhere to command from above. No shot gets through another army's wall (shells and drones included), so an enemy has to break it down first. A general is never hit. A turret reaches as far as anything with the same range reaches it. Walls and the sentry, flak and point-defence turrets go up only within 75 m of a Command Core of your own army, and never within 75 m of an enemy's: guard your base, not theirs. Z, when it means nothing else, lets go and picks the Wall (F2 the floor, F3 the ramp); a click with it in hand builds where its preview is green. With units selected, a ring on the ground shows where an order would send them.",
  },
  // The war: armies, the dark, the map, and commanding from the ground.
  start(game) {
    const command = startCommand(game);
    // (Kept in reach by name too, for the checks that drive it.)
    return Object.assign(command, { command });
  },
};
