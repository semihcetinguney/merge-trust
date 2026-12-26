import { Injectable, signal } from "@angular/core";

@Injectable({ providedIn: "root" })
export class Favourites {
  readonly names = signal<string[]>([]);

  add(name: string): void {
    if (this.names().some((n) => n.toLowerCase() === name.toLowerCase())) return;
    this.names.update((names) => [...names, name]);
  }

  remove(name: string): void {
    this.names.update((names) => names.filter((n) => n !== name));
  }
}
