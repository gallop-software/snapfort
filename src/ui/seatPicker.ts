import { fetchSeats, loadSeat, type SeatChoice } from "../net/seat";

/** Text made safe to put in HTML. */
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * "Play as" in the settings: a dropdown of the key's players (only when it has
 * more than one), so a key with dozens of them still fits. The one this device
 * plays as is chosen; one someone else is playing as right now is greyed out
 * ("playing") and cannot be picked, so nobody is ever sent off. The list is
 * asked for again each time the settings open.
 */
let shared: SeatPicker | null = null;

/** The one picker (the home page's settings and a world's are the same box): the page showing it sets `onPick`. */
export function seatPicker(key: () => string | null): SeatPicker {
  return (shared ??= new SeatPicker(key));
}

export class SeatPicker {
  /** A free player was picked. */
  onPick: (seat: SeatChoice) => void = () => {};
  private list: SeatChoice[] = [];
  private current: string | null = loadSeat();
  private readonly row = document.getElementById("seat-row")!;
  private readonly select = document.getElementById("seat-select") as HTMLSelectElement;

  constructor(private readonly key: () => string | null) {
    this.select.addEventListener("change", () => {
      const seat = this.list.find((s) => s.id === this.select.value);
      if (!seat || (seat.busy && seat.id !== this.current) || seat.id === this.current) return this.paint();
      this.current = seat.id;
      this.paint();
      this.onPick(seat);
    });
    // Each time the settings open, the list is fresh (who is playing changes).
    const settings = document.getElementById("settings")!;
    new MutationObserver(() => {
      if (!settings.hidden) void this.refresh();
    }).observe(settings, { attributes: true, attributeFilter: ["hidden"] });
  }

  /** Asks the server for the key's players now. */
  async refresh(): Promise<void> {
    this.list = await fetchSeats(this.key());
    this.paint();
  }

  /** The key's players, as last asked for. */
  get seats(): readonly SeatChoice[] {
    return this.list;
  }

  /** This device plays as `id` now (the server said so): marked, and not counted as someone else playing. */
  setCurrent(id: string | null, name?: string): void {
    this.current = id;
    const seat = this.list.find((s) => s.id === id);
    if (seat && name) seat.name = name;
    this.paint();
  }

  private paint(): void {
    this.row.hidden = this.list.length < 2;
    this.select.innerHTML = this.list
      .map((s) => {
        const mine = s.id === this.current;
        const playing = s.busy && !mine;
        return `<option value="${s.id}"${mine ? " selected" : ""}${playing ? " disabled" : ""}>${escape(s.name)}${playing ? " · playing" : ""}</option>`;
      })
      .join("");
    // (No player of this device's yet: nothing is chosen until one is picked.)
    if (!this.list.some((s) => s.id === this.current)) this.select.selectedIndex = -1;
  }
}
