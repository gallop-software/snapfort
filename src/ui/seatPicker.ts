import { askToFreeSeat, fetchSeats, letGoSeat, loadSeat, type SeatChoice } from "../net/seat";

/** Text made safe to put in HTML. */
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * "Play as" in the settings: a dropdown of the key's players (only when it has
 * more than one), so a key with dozens of them still fits. The one this device
 * plays as is chosen; one someone else is playing as right now is greyed out
 * ("playing") and cannot be picked, so nobody is ever sent off. A username
 * belongs to the device that first played as it (user, 2026-12-05): on any
 * other device it shows locked, and picking it offers only to email the
 * key's buyer a link that frees it (a lost device). The device it belongs to
 * can let it go. The list is asked for again each time the settings open.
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
  private readonly note = document.getElementById("seat-note")!;
  /** A locked username picked: the note offers the link that frees it. */
  private asking: SeatChoice | null = null;
  /** What the note said last (sent a link, let go), kept until the list changes. */
  private said: string | null = null;

  constructor(private readonly key: () => string | null) {
    this.note.addEventListener("click", (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "free") void this.free();
      if (act === "let-go") void this.letGo();
    });
    this.select.addEventListener("change", () => {
      const seat = this.list.find((s) => s.id === this.select.value);
      // Another device's: nothing changes, but the way to free it (a lost device) is offered.
      if (seat?.locked && seat.id !== this.current) {
        this.asking = seat;
        this.said = null;
        return this.paint();
      }
      this.asking = null;
      this.said = null;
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
    this.asking = null;
    this.said = null;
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
        const locked = !!s.locked && !mine;
        const playing = s.busy && !mine && !locked;
        return `<option value="${s.id}"${mine ? " selected" : ""}${playing ? " disabled" : ""}>${locked ? "🔒 " : ""}${escape(s.name)}${locked ? " · another device" : playing ? " · playing" : ""}</option>`;
      })
      .join("");
    // (No player of this device's yet: nothing is chosen until one is picked.)
    if (!this.list.some((s) => s.id === this.current)) this.select.selectedIndex = -1;
    this.paintNote();
  }

  /** Under the box: why a locked name cannot be picked (and the link that frees it), or that this device's name stays here. */
  private paintNote(): void {
    const mine = this.list.find((s) => s.id === this.current);
    let html = "";
    if (this.said) html = escape(this.said);
    else if (this.asking) html = `${escape(this.asking.name)} belongs to another device. Lost that device? <button type="button" class="link" data-act="free">Email a link to free it</button>`;
    else if (mine) html = `${escape(mine.name)} stays on this device. <button type="button" class="link" data-act="let-go">Let another device use it</button>`;
    this.note.innerHTML = html;
    this.note.hidden = !html || this.list.length < 2;
  }

  /** Emails the key's buyer the link that frees the locked name picked. */
  private async free(): Promise<void> {
    const key = this.key(), seat = this.asking;
    if (!key || !seat) return;
    const to = await askToFreeSeat(key, seat.id);
    this.said = to ? `A link to free ${seat.name} is on its way to ${to}.` : `Couldn't send it. Try again later.`;
    this.asking = null;
    this.paintNote();
  }

  /** This device's name is let go: the next device to play as it gets it. */
  private async letGo(): Promise<void> {
    const key = this.key(), seat = this.list.find((s) => s.id === this.current);
    if (!key || !seat) return;
    const ok = await letGoSeat(key, seat.id);
    this.said = ok ? `The next device to play as ${seat.name} gets it.` : `Couldn't do that. Try again later.`;
    this.paintNote();
  }
}
