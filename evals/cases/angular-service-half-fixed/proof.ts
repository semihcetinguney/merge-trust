import { TestBed } from "@angular/core/testing";
import { expect, test } from "vitest";
import { Favourites } from "./favourites";

test("favourites ignore upper and lower case", () => {
  const favourites = TestBed.inject(Favourites);
  favourites.add("Pen");
  favourites.add("PEN");
  expect(favourites.names()).toEqual(["Pen"]);

  favourites.remove("pen");
  expect(favourites.names()).toEqual([]);
});
