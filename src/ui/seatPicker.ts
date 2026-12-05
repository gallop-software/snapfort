import { fetchSeats, loadSeat, type SeatChoice } from "../net/seat";

/** Text made safe to put in HTML. */
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * "Who's playing?" in the settings: a tile for each of the key's players (only
 * when it has more than one). The one this device plays as is marked; one
 * someone else is playing as right now is greyed out and cannot be picked, so
 * nobody is ever sent off. The list is asked for again each time the settings open.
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
  private readonly tiles = document.getElementById("seat-tiles")!;

  constructor(private readonly key: () => string | null) {
    this.tiles.addEventListener("click", (e) => {
      const button = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-seat]");
      const seat = this.list.find((s) => s.id === button?.dataset.seat);
      if (!seat || button!.disabled || seat.id === this.current) return;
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
    this.tiles.innerHTML = this.list
      .map((s) => {
        const mine = s.id === this.current;
        return `<button type="button" role="radio" data-seat="${s.id}" aria-checked="${mine}"${s.busy && !mine ? " disabled" : ""}><i style="background:${escape(s.color)}"></i>${escape(s.name)}</button>`;
      })
      .join("");
  }
}
